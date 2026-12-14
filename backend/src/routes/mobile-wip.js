// Retour WIP P1 (migration 053, décision du 2026-12-09) : une bobine sortie vers la production (export, demande, ou
// sortie avant l'application) revient au magasin, entamée ; elle va toujours en WIP P1 (niveau 0 des blocs E, F, G).
// Magasin : magasinier, chef de magasin, administrateur.
//
//   POST /api/mobile/wip/lire { qr }                       ticket vert d'une bobine : référence, lot, taille, déjà connue ?
//   POST /api/mobile/wip/place { mode, bobines }           emplacement donné par l'application (rien n'est enregistré)
//   POST /api/mobile/wip/ranger { envoi, mode, bobines, emplacement }   l'étiquette scannée : les bobines entrent au stock
//
// bobines = [{ qr, niveau }] : le ticket vert et le niveau de la bobine (1, 2 ou 3) choisi par le magasinier
// (migration 056 : le magasin ne connaît pas la quantité restante ; le niveau est montré quand la bobine ressort,
// et proposé à son prochain retour).
// Comme l'import : une palette porte une seule taille de bobines (6 petites, 2 moyennes ou 1 grande au maximum),
// références et lots mélangés, et se pose sur un emplacement WIP entièrement vide. Une bobine séparée va sur une
// palette WIP de même taille qui a de la place (d'abord près de la même référence), sinon sur une place vide.
// Seul l'emplacement donné est accepté ; s'il a été pris entre-temps, l'application en donne un autre.
const express = require('express');
const db = require('../db');
const R = require('../rangement');
const { verrouillerStock, libererStock } = require('../verrou-stock');
const { occupation, poserQuantite } = require('./stock');
const { enregistrerMouvements } = require('../historique');
const { typesDuCatalogue, normaliserReference } = require('../articles');
const { lireTicket, lireEmplacement, sansUnicite } = require('../ticket');
const { etiquetteLibre, rangementLibre, familleDe } = require('../regles');
const { nomEmplacement } = require('../plan');

const router = express.Router();
const refus = (status, message) => Object.assign(new Error(message), { status });
const LIBELLE_TAILLE = { petite: 'petites', moyenne: 'moyennes', grande: 'grandes' };
const NIVEAUX = [1, 2, 3];

// Ticket vert d'une bobine du catalogue ; refus clair sinon
async function lireBobine(connexion, qr) {
  // règle « étiquette non unique » (page Règles, retour WIP) : référence, quantité et lot seulement ; doubles acceptés
  const t = (await etiquetteLibre(connexion, 'wip', 'bobine')) ? sansUnicite(lireTicket(qr)) : lireTicket(qr);
  if (!t) throw refus(400, "Ce QR n'est pas un ticket vert lisible : visez le QR du bas du ticket vert de la bobine.");
  const reference = normaliserReference(t.reference);
  const article = (await typesDuCatalogue(connexion, [reference])).get(reference);
  if (!article) throw refus(400, `${reference} est absente du catalogue Articles : ajoutez-la dans la page Articles (famille bobine).`);
  if (article.type !== 'bobine') throw refus(400, `${reference} n'est pas une bobine (catalogue : ${article.type}) : seules les bobines reviennent en WIP P1.`);
  const lot = t.suffixe ? `${t.lot}-${t.suffixe}` : t.lot;
  let sortieConnue = false;
  if (t.cle) {
    const [[s]] = await connexion.query(
      "SELECT 1 AS oui FROM controles_mobile WHERE controle = 'export' AND ticket = ? AND resultat IN ('prelevement_ok', 'sortie_terminee') LIMIT 1",
      [t.cle]
    );
    sortieConnue = !!s;
  }
  // niveau noté au dernier retour de ce colis : proposé de nouveau
  const [[avant]] = t.cle
    ? await connexion.query('SELECT niveau FROM retours_wip WHERE ticket = ? AND niveau IS NOT NULL ORDER BY id DESC LIMIT 1', [t.cle])
    : [[null]];
  return { qr, reference, lot, colis: t.colis, ticket: t.cle, taille_bobine: article.taille_bobine, sortie_connue: sortieConnue, niveau_precedent: avant?.niveau ?? null };
}

// Bobines envoyées par le téléphone, lues et contrôlées (une seule taille sur une palette, au maximum sa capacité)
async function lireBobines(connexion, mode, brut) {
  if (!['palette', 'separee'].includes(mode)) throw refus(400, 'Mode inconnu : palette ou bobine séparée.');
  if (!Array.isArray(brut) || !brut.length) throw refus(400, 'Aucune bobine scannée.');
  if (mode === 'separee' && brut.length !== 1) throw refus(400, 'Une bobine séparée se range seule.');
  const bobines = [];
  for (const b of brut) {
    const lue = await lireBobine(connexion, String(b?.qr ?? '').trim().slice(0, 500));
    const niveau = Number(b?.niveau);
    if (!NIVEAUX.includes(niveau)) throw refus(400, `${lue.reference} : choisissez le niveau de la bobine (1, 2 ou 3).`);
    if (lue.ticket && bobines.some((x) => x.ticket === lue.ticket)) throw refus(400, `Le colis n° ${lue.colis} de ${lue.reference} est scanné deux fois.`);
    bobines.push({ ...lue, niveau });
  }
  const tailles = [...new Set(bobines.map((b) => b.taille_bobine))];
  if (tailles.length > 1) throw refus(400, `Une palette porte une seule taille de bobines (ici : ${tailles.map((t) => LIBELLE_TAILLE[t]).join(' et ')}) : faites une palette par taille.`);
  const max = R.capacite({ type: 'bobine', taille_bobine: tailles[0] });
  if (bobines.length > max) throw refus(400, `Une palette de ${LIBELLE_TAILLE[tailles[0]]} bobines en porte ${max} au maximum (ici ${bobines.length}).`);
  return bobines;
}

// Emplacement WIP P1 pour ces bobines ; null s'il n'y a aucune place
function placeWip(occ, mode, bobines) {
  const parPlace = new Map();
  for (const l of occ) if (l.emplacement && Number(l.quantite) > 0) parPlace.set(l.emplacement, [...(parPlace.get(l.emplacement) ?? []), l]);
  const places = R.emplacementsParProximite(0, 'bobine_wip');
  if (mode === 'separee') {
    const b = bobines[0];
    const unite = { type: 'bobine', taille_bobine: b.taille_bobine };
    const max = R.capacite(unite);
    const avecPlace = places.filter((c) => {
      const ici = parPlace.get(c);
      if (!ici) return false;
      const n = ici.reduce((s, l) => s + Number(l.quantite), 0);
      return !ici.some((l) => l.reserve) && ici.every((l) => l.type === 'bobine' && l.taille_bobine === b.taille_bobine && !l.palette_cosses_id) && n + 1 <= max;
    });
    // d'abord une palette qui a déjà cette référence, puis la plus proche de la porte
    const memeRef = avecPlace.find((c) => parPlace.get(c).some((l) => String(l.reference).toUpperCase() === b.reference));
    const choix = memeRef ?? avecPlace[0];
    if (choix) return { code: choix, nouvelle: false };
  }
  const vide = places.find((c) => !parPlace.has(c));
  return vide ? { code: vide, nouvelle: true } : null;
}

const texteBobines = (n) => `${n} bobine${n > 1 ? 's' : ''}`;

// Rangement libre des bobines (page Règles) : la place WIP P1 choisie par le magasinier (la zone WIP reste imposée :
// niveau 0 des blocs E, F et G), si elle peut les recevoir (palette : place entièrement vide ; bobine séparée : bobines
// de même taille et de la place). Message de refus, ou null.
async function refusPlaceLibre(connexion, mode, bobines, code) {
  if (R.typeEmplacement(code) !== 'bobine_wip') {
    return `Les bobines WIP P1 se rangent au niveau 0 des blocs E, F et G, pas en ${nomEmplacement(code)}.`;
  }
  const libres = await rangementLibre(connexion);
  const ici = (await occupation(connexion, true))
    .filter((l) => l.emplacement === code && Number(l.quantite) > 0 && !(l.reserve && libres.includes(familleDe(l))));
  if (mode === 'palette') {
    return ici.length ? `${nomEmplacement(code)} n'est pas vide (${ici[0].reference}) : une palette se pose sur une place vide.` : null;
  }
  const b = bobines[0];
  if (ici.some((l) => l.type !== 'bobine' || l.taille_bobine !== b.taille_bobine || l.palette_cosses_id)) {
    return `${nomEmplacement(code)} porte d'autres produits : la bobine ${b.taille_bobine} va sur une palette WIP de ${LIBELLE_TAILLE[b.taille_bobine]} ou une place vide.`;
  }
  const max = R.capacite({ type: 'bobine', taille_bobine: b.taille_bobine });
  const n = ici.reduce((s, l) => s + Number(l.quantite), 0);
  return n + 1 > max ? `${nomEmplacement(code)} est plein : une palette contient au maximum ${max} ${LIBELLE_TAILLE[b.taille_bobine]}.` : null;
}

// POST /lire { qr }
router.post('/lire', async (req, res, next) => {
  try {
    const b = await lireBobine(db, String(req.body?.qr ?? '').trim().slice(0, 500));
    // déjà revenue et toujours en WIP ? (même ticket)
    const [[deja]] = b.ticket
      ? await db.query(
        `SELECT w.emplacement FROM retours_wip w JOIN placements p ON p.reception_id = w.reception_id AND p.emplacement = w.emplacement AND p.quantite > 0
         WHERE w.ticket = ? ORDER BY w.id DESC LIMIT 1`, [b.ticket])
      : [[null]];
    res.json({ ...b, deja_en_wip: deja ? nomEmplacement(deja.emplacement) : null });
  } catch (err) { next(err); }
});

// POST /place { mode, bobines }
router.post('/place', async (req, res, next) => {
  try {
    const bobines = await lireBobines(db, req.body?.mode, req.body?.bobines);
    if ((await rangementLibre(db)).includes('bobine')) {
      const quoi = req.body.mode === 'palette' ? `la palette (${texteBobines(bobines.length)}) sur la place WIP P1 vide de votre choix` : `la bobine ${bobines[0].reference} sur la place WIP P1 de votre choix`;
      return res.json({ code: null, nom: null, nouvelle: false, libre: true, message: `Rangement libre : posez ${quoi} (niveau 0 des blocs E, F et G), puis scannez l'étiquette de l'emplacement.` });
    }
    const place = placeWip(await occupation(db), req.body.mode, bobines);
    if (!place) throw refus(409, 'Aucune place WIP P1 libre (niveau 0 des blocs E, F et G) : appelez le chef.');
    const quoi = req.body.mode === 'palette' ? `la palette (${texteBobines(bobines.length)})` : `la bobine ${bobines[0].reference}`;
    res.json({
      code: place.code, nom: nomEmplacement(place.code), nouvelle: place.nouvelle,
      message: `Posez ${quoi} en ${nomEmplacement(place.code)}${place.nouvelle ? ' (place vide)' : ' (sur la palette WIP déjà là)'}, puis scannez l'étiquette de l'emplacement.`,
    });
  } catch (err) { next(err); }
});

// Import « RETOUR-WIP-AAAA-MM-JJ » du jour (créé au premier retour)
async function importDuJour(connexion, utilisateurId) {
  const numero = `RETOUR-WIP-${new Date().toISOString().slice(0, 10)}`;
  const [[imp]] = await connexion.query('SELECT id FROM imports WHERE numero_livraison = ? FOR UPDATE', [numero]);
  if (imp) return imp.id;
  const [r] = await connexion.query(
    `INSERT INTO imports (numero_livraison, statut, reception, date_envoi, date_creation, date_ajout_stock, cree_par, ajoute_par)
     VALUES (?, 'ajoute', 'terminee', NOW(), NOW(), NOW(), ?, ?)`,
    [numero, utilisateurId, utilisateurId]
  );
  return r.insertId;
}

// POST /ranger { envoi, mode, bobines, emplacement }
router.post('/ranger', async (req, res, next) => {
  const connexion = await db.getConnection();
  try {
    await verrouillerStock(connexion);
    await connexion.beginTransaction();
    const envoi = String(req.body?.envoi ?? '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(envoi)) throw refus(400, "Identifiant de l'envoi manquant");
    const [[deja]] = await connexion.query('SELECT COUNT(*) AS n, MIN(emplacement) AS emplacement FROM retours_wip WHERE envoi = ?', [envoi]);
    if (Number(deja.n)) {
      await connexion.commit();
      return res.json({ rejoue: true, code: deja.emplacement, message: `Déjà rangé en ${nomEmplacement(deja.emplacement)} : ${texteBobines(Number(deja.n))} en WIP P1.` });
    }
    const mode = req.body?.mode;
    const bobines = await lireBobines(connexion, mode, req.body?.bobines);
    const scanne = lireEmplacement(req.body?.emplacement);
    if (!scanne || !R.lireCode(scanne)) throw refus(400, "Ce QR n'est pas une étiquette d'emplacement du magasin.");
    const libre = (await rangementLibre(connexion)).includes('bobine');
    if (libre) {
      const refusLibre = await refusPlaceLibre(connexion, mode, bobines, scanne);
      if (refusLibre) throw refus(409, `${refusLibre} Choisissez un autre emplacement. Rien n'est enregistré.`);
    }
    const place = libre ? { code: scanne } : placeWip(await occupation(connexion, true), mode, bobines);
    if (!place) throw refus(409, 'Aucune place WIP P1 libre (niveau 0 des blocs E, F et G) : appelez le chef. Rien n\'est enregistré.');
    if (scanne !== place.code) {
      await connexion.rollback();
      return res.status(409).json({
        code: place.code, nom: nomEmplacement(place.code),
        message: `${mode === 'palette' ? 'La palette' : 'La bobine'} va en ${nomEmplacement(place.code)}, pas en ${nomEmplacement(scanne)}. Posez-la en ${nomEmplacement(place.code)} et scannez cette étiquette. Rien n'est enregistré.`,
      });
    }

    const importId = await importDuJour(connexion, req.utilisateur.id);
    const lignes = new Map();
    for (const b of bobines) {
      const [[existante]] = await connexion.query(
        "SELECT id, reference, lot, type, taille_bobine FROM receptions WHERE import_id = ? AND reference = ? AND lot = ? AND type = 'bobine' FOR UPDATE",
        [importId, b.reference, b.lot]
      );
      let ligne = existante;
      if (!ligne) {
        const [r] = await connexion.query(
          `INSERT INTO receptions (import_id, type, taille_bobine, reference, lot, date_reception, quantite, commentaire, utilisateur_id)
           VALUES (?, 'bobine', ?, ?, ?, NOW(), 0, 'Retour WIP P1', ?)`,
          [importId, b.taille_bobine, b.reference, b.lot, req.utilisateur.id]
        );
        ligne = { id: r.insertId, reference: b.reference, lot: b.lot, type: 'bobine', taille_bobine: b.taille_bobine };
      }
      await connexion.query('UPDATE receptions SET quantite = quantite + 1 WHERE id = ?', [ligne.id]);
      await poserQuantite(connexion, ligne.id, place.code, 1);
      await connexion.query(
        `INSERT INTO retours_wip (envoi, mode, ticket, qr, reference, lot, niveau, sortie_connue, emplacement, reception_id, utilisateur_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [envoi, mode, b.ticket, b.qr, b.reference, b.lot, b.niveau, b.sortie_connue, place.code, ligne.id, req.utilisateur.id]
      );
      const a = lignes.get(ligne.id) ?? { ligne, quantite: 0, colis: b.colis };
      a.quantite++;
      lignes.set(ligne.id, a);
    }
    await enregistrerMouvements(connexion, [...lignes.values()].map((a) => ({
      origine: 'retour_wip', ligne: { ...a.ligne, reception_id: a.ligne.id }, quantite: a.quantite, depuis: null, vers: place.code,
      commentaire: `Retour de la production${libre ? ' (rangement libre)' : ''} : ${mode === 'palette' ? 'palette' : 'bobine séparée'} · niveau ${[...new Set(bobines.filter((b) => b.lot === a.ligne.lot && b.reference === a.ligne.reference).map((b) => b.niveau))].join(' et ')}`,
      colis: a.quantite === 1 ? a.colis : null, utilisateurId: req.utilisateur.id,
    })));
    await connexion.commit();
    const inconnues = bobines.filter((b) => !b.sortie_connue).length;
    res.json({
      rejoue: false, code: place.code,
      message: `${texteBobines(bobines.length)} rangée${bobines.length > 1 ? 's' : ''} en ${nomEmplacement(place.code)} (WIP P1) : elle${bobines.length > 1 ? 's' : ''} sortira${bobines.length > 1 ? 'ont' : ''} en premier.` +
        (inconnues ? ` ${inconnues} sans sortie connue dans l'application.` : ''),
    });
  } catch (err) {
    await connexion.rollback();
    next(err);
  } finally {
    await libererStock(connexion);
    connexion.release();
  }
});

module.exports = router;
