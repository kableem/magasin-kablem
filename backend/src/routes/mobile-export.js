// Sortie vers la production préparée sur le mobile : le magasinier doit prendre le bon produit
// au bon emplacement, dans l'ordre imposé par le FIFO (mêmes règles que la page Export du web).
//
//   1. POST /preparer : « 3 × F0411 vers P1 ». L'API calcule les prélèvements FIFO (lot, emplacement,
//      quantité) et les réserve : une autre sortie en préparation ne peut pas les prendre.
//   2. POST /:id/scan : QR de l'emplacement puis ticket du produit. Bon emplacement + bon lot =
//      prélèvement validé ; sinon alerte (faux emplacement, mauvais produit, lot non FIFO), journalisée.
//   3. Dernier prélèvement validé : la sortie est enregistrée exactement comme sur le web
//      (exports + export_details), les produits quittent le stock et les places sont libérées.
//      Si le stock a changé entre-temps (sortie faite depuis le web), rien ne sort.
//
// Connecteurs servis par sachet (migration 062) : à la préparation, le magasinier choisit « Carton » (comme avant) ou
// « Sachet » (mode: 'sachet', la quantité compte en sachets). Sachet : emplacement + ticket du carton (POST /:id/scan,
// FIFO, un carton déjà entamé du même lot d'abord), puis ticket du sachet pris (POST /:id/sachet). Le carton reste au
// stock avec quantité − pièces du sachet ; son nouveau ticket s'imprime depuis la page « Tickets connecteurs » du web ; vide, il quitte
// le stock à la fin de la sortie. POST /:id/changer-carton : le carton ouvert n'est pas le bon (aucun sachet pris).
//
// Administrateur seulement : le FIFO est proposé, mais il peut prendre un autre lot ou un autre emplacement
// de la même référence. Le produit scanné remplace autant de produits du parcours FIFO (les plus récents
// d'abord) ; la prise et la sortie sont marquées « hors FIFO ». Les autres rôles gardent le FIFO imposé.
const express = require('express');
const { piecesDuTicket, piecesParLigne, piecesDe, niveauxWip, bobinesWip, marquerNiveauxWip, niveauxAPrendre } = require('../pieces');
const db = require('../db');
const R = require('../rangement');
const { estPlaceWip } = require('../plan');
const { lignesEnStock, horsNonConformes } = require('./stock');
const { capaciteTampon } = require('../parametres');
const { etiquetteLibre, wipReferenceSeule, marquerWipProche } = require('../regles');
const { estGestionnaire } = require('../middleware/auth');
const { calculerSortie, enregistrerSortie, lireDemande, DESTINATIONS } = require('./exports');
const { lireTicket, lireEmplacement, memeLot, messageIllisible, sansUnicite, lotSansSuffixe } = require('../ticket');
const { verrouillerStock, libererStock } = require('../verrou-stock');
const { outils } = require('./mobile');
const { expirerPreparations, retirerReserves } = require('../reservations');
const D = require('../descentes');
const Demandes = require('./mobile-demandes');
const CE = require('../cartons-entames');

const { enregistrer, operation, UUID } = outils;
const router = express.Router();

const erreur = (status, message) => Object.assign(new Error(message), { status });
const code = (e) => e ?? 'non rangé';
const estAdmin = (utilisateur) => utilisateur?.role === 'admin';

// Stock en place moins ce que les autres sorties en préparation ont déjà réservé
// (une palette de connecteurs descendue pour être complétée est bloquée jusqu'à son retour)
const stockDisponible = async (connexion) =>
  marquerNiveauxWip(connexion, await marquerWipProche(connexion, await retirerReserves(connexion, (await lignesEnStock(connexion, true)).filter((l) => !l.palette_descendue))));

// Préparation et ses prélèvements, pour le téléphone
async function chargerPreparation(connexion, id, verrou = false) {
  const [[p]] = await connexion.query(
    `SELECT id, uuid, reference, quantite, destination, mode, carton_ouvert, statut, motif_fin, export_id, utilisateur_id,
            DATE_FORMAT(date_creation, '%Y-%m-%dT%H:%i:%s') AS date_creation
     FROM preparations_export WHERE id = ? ${verrou ? 'FOR UPDATE' : ''}`,
    [id]
  );
  if (!p) return null;
  const [lignes] = await connexion.query(
    `SELECT id, ordre, placement_id, reception_id, lot, DATE_FORMAT(date_reception, '%Y-%m-%dT%H:%i:%s') AS date_reception,
            emplacement, quantite, preleves, valide, hors_fifo, carton_entame_id
     FROM preparation_lignes WHERE preparation_id = ? ORDER BY ordre ${verrou ? 'FOR UPDATE' : ''}`,
    [id]
  );
  const [[info]] = await connexion.query(
    `SELECT r.type, r.taille_bobine FROM preparation_lignes l JOIN receptions r ON r.id = l.reception_id
     WHERE l.preparation_id = ? LIMIT 1`,
    [id]
  );
  // pièces des colis à prendre (visibilité seulement : la sortie se compte en colis)
  const infos = await piecesParLigne(connexion, lignes.map((l) => l.reception_id));
  const niveaux = await niveauxWip(connexion, lignes.map((l) => l.reception_id)); // bobines WIP P1 : niveau 1, 2 ou 3
  const bobines = await bobinesWip(connexion, lignes.map((l) => l.reception_id));
  const prelevements = lignes.map((l) => {
    const pc = piecesDe(infos.get(l.reception_id), l.quantite);
    const wip = estPlaceWip(l.emplacement);
    // niveau à prendre : la bobine la plus entamée (1, puis 2, puis 3), reconnue à l'œil par le magasinier
    const prendre = wip && !l.valide ? niveauxAPrendre(bobines.get(l.reception_id), l.emplacement, l.quantite, l.preleves ?? 0) : null;
    return { ...l, valide: !!l.valide, hors_fifo: !!l.hors_fifo, wip, niveau_wip: wip ? niveaux.get(l.reception_id) ?? null : null, niveau_a_prendre: prendre, pieces: pc?.pieces ?? null, pieces_approx: pc?.approx ?? false };
  });
  // Mode sachet : le carton de chaque prélèvement, le carton ouvert, les sachets déjà pris
  let sachet = {};
  if (p.mode === 'sachet') {
    const ids = [...new Set([...lignes.map((l) => l.carton_entame_id), p.carton_ouvert].filter(Boolean))];
    const [cartons] = ids.length
      ? await connexion.query(
        `SELECT id, colis, lot, pieces, pieces_initiales, emplacement, statut, import_id, compte_le IS NOT NULL AS compte,
                (compte_le IS NOT NULL OR import_id IS NOT NULL) AND pieces_imprimees IS NULL AS ticket_a_imprimer
         FROM cartons_entames WHERE id IN (?)`, [ids])
      : [[]];
    const parId = new Map(cartons.map((c) => [c.id, c]));
    // carton importé de l'ancienne base, ou aux sachets comptés : entamé même si ses pièces d'origine sont inconnues ; ticket_a_imprimer :
    // nouveau ticket de l'application (import, sachets comptés) pas encore imprimé
    const vue = (c) => (c ? {
      colis: c.colis, lot: c.lot, pieces: c.pieces, pieces_initiales: c.pieces_initiales, emplacement: c.emplacement,
      entame: c.pieces < c.pieces_initiales || !!c.import_id || !!c.compte, vide: c.statut === 'vide', ticket_a_imprimer: !!c.ticket_a_imprimer,
    } : null);
    for (const l of prelevements) {
      l.carton = vue(parId.get(l.carton_entame_id));
      if (l.carton) {
        l.pieces = l.carton.pieces;
        l.pieces_approx = false;
      }
    }
    const [[s]] = await connexion.query(
      'SELECT COUNT(*) AS n, CAST(COALESCE(SUM(pieces), 0) AS SIGNED) AS pieces FROM sachets_sortis WHERE preparation_id = ?', [id]
    );
    // carton sans ticket de l'application : sachets déjà comptés (ticket du carton pas encore créé)
    const comptage = await CE.comptageEnCours(connexion, id);
    sachet = { carton: vue(parId.get(p.carton_ouvert)), sachets_pris: Number(s.n), pieces_sorties: Number(s.pieces), comptage: comptage.sachets ? comptage : null };
  }
  return {
    ...p,
    ...sachet,
    type: info?.type ?? null,
    taille_bobine: info?.taille_bobine ?? null,
    lignes: prelevements,
    restants: prelevements.filter((l) => !l.valide).length,
  };
}

// La vue du téléphone ne contient pas les identifiants internes
const pourTelephone = (p) => p && {
  ...p,
  uuid: undefined,
  utilisateur_id: undefined,
  carton_ouvert: undefined,
  // le lot sans le suffixe de l'étiquette : c'est lui qui compte pour le FIFO (« 202698008-1 » → « 202698008 »)
  lignes: p.lignes.map(({ placement_id, reception_id, carton_entame_id, ...l }) => ({ ...l, lot: lotSansSuffixe(l.lot) })),
};

function verifierProprietaire(p, utilisateur) {
  if (!p) throw erreur(404, 'Sortie introuvable');
  if (p.utilisateur_id !== utilisateur.id && !estGestionnaire(utilisateur)) {
    throw erreur(403, "Cette sortie est préparée par un autre magasinier");
  }
}

// Mode sachet : le carton à ouvrir. FIFO (le lot le plus ancien) ; dans ce lot, un carton déjà entamé et libre d'abord
// (on le finit avant d'en ouvrir un autre). Renvoie { ligne, carton } (carton : null si un carton neuf) ou { erreur }.
async function choisirCarton(connexion, disponible, reference) {
  const sortie = calculerSortie(disponible, reference, 1);
  if (sortie.erreur) return sortie;
  const fifo = sortie.prelevements[0].ligne;
  const lotsFifo = lotSansSuffixe(fifo.lot).split('/');
  const memeRef = disponible.filter((l) => l.reference.toUpperCase() === reference);
  for (const c of await CE.cartonsLibres(connexion, reference)) {
    if (!lotsFifo.includes(c.lot)) continue;
    const ligne = memeRef.find((l) => l.reception_id === c.reception_id && l.emplacement === c.emplacement)
      ?? memeRef.find((l) => l.reception_id === c.reception_id);
    if (ligne) return { ligne, carton: c };
  }
  return { ligne: fifo, carton: null };
}

// Mode sachet : un carton réservé pour la sortie (un colis de sa ligne de stock)
async function ajouterCarton(connexion, preparationId, ordre, { ligne, carton }) {
  await connexion.query(
    `INSERT INTO preparation_lignes (preparation_id, ordre, placement_id, reception_id, lot, date_reception, emplacement, quantite, carton_entame_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    [preparationId, ordre, ligne.id, ligne.reception_id, ligne.lot, ligne.date_reception.replace('T', ' '), ligne.emplacement, carton?.id ?? null]
  );
}

// GET /api/mobile/export/references?q=F04 : références en stock (disponibles pour une sortie) qui contiennent le
// texte tapé, pour la saisie au clavier de la référence demandée par la production. 10 au plus, avec le disponible.
router.get('/references', async (req, res, next) => {
  try {
    const q = String(req.query.q ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
    if (!q) return res.json([]);
    const lignes = await retirerReserves(db, (await lignesEnStock(db)).filter((l) => !l.palette_descendue && l.emplacement));
    const parReference = new Map();
    for (const l of lignes) {
      const ref = String(l.reference).toUpperCase();
      if (!ref.includes(q)) continue;
      const r = parReference.get(ref) ?? { reference: ref, type: l.type, disponible: 0 };
      r.disponible += Number(l.quantite);
      parReference.set(ref, r);
    }
    // celles qui commencent par le texte tapé d'abord, puis par ordre alphabétique
    const liste = [...parReference.values()].sort((a, b) => Number(b.reference.startsWith(q)) - Number(a.reference.startsWith(q)) || a.reference.localeCompare(b.reference));
    res.json(liste.slice(0, 10));
  } catch (err) { next(err); }
});

// POST /api/mobile/export/preparer  { uuid, reference, quantite, destination, demande_id?, mode? }
// mode : 'carton' (par défaut) ou 'sachet' (connecteurs seulement : la quantité compte en sachets)
// demande_id : sortie pour une demande du filiste (migration 048) : la demande passe « en préparation »
router.post('/preparer', async (req, res, next) => {
  const uuid = String(req.body?.uuid ?? '');
  if (!UUID.test(uuid)) return res.status(400).json({ message: "Identifiant d'opération (uuid) manquant ou invalide" });
  const demande = lireDemande(req.body || {});
  if (demande.erreur) return res.status(400).json({ message: demande.erreur });
  const destination = String(req.body.destination || '').trim().toUpperCase();
  const mode = req.body.mode === 'sachet' ? 'sachet' : 'carton';
  if (!DESTINATIONS.includes(destination)) {
    return res.status(400).json({ message: `La destination est obligatoire : ${DESTINATIONS.join(', ')}` });
  }
  const connexion = await db.getConnection();
  try {
    await verrouillerStock(connexion);
    await connexion.beginTransaction();
    // Même uuid renvoyé (coupure Wi-Fi) : la même préparation
    const [[deja]] = await connexion.query('SELECT id FROM preparations_export WHERE uuid = ?', [uuid]);
    if (deja) {
      await connexion.rollback();
      return res.json({ ...pourTelephone(await chargerPreparation(db, deja.id)), rejoue: true });
    }
    await expirerPreparations(connexion);
    const [[enCours]] = await connexion.query(
      "SELECT id, reference, quantite FROM preparations_export WHERE statut = 'en_cours' AND utilisateur_id = ? LIMIT 1",
      [req.utilisateur.id]
    );
    if (enCours) {
      await connexion.rollback();
      return res.status(409).json({
        message: `Terminez ou annulez d'abord la sortie en cours (${enCours.quantite} × ${enCours.reference})`,
        preparation_id: enCours.id,
      });
    }
    // Un carton ouvert par la sortie précédente : ses cosses restantes doivent d'abord descendre
    const descente = await D.descenteEnCours(connexion, req.utilisateur.id);
    if (descente) {
      await connexion.rollback();
      return res.status(409).json({ code: 'descente_requise', message: `D'abord : ${D.texteDescente(descente)}`, descente });
    }

    // Demande du filiste : encore en attente, même référence
    const demandeId = Number(req.body.demande_id) > 0 ? Number(req.body.demande_id) : null;
    if (demandeId) {
      const d = await Demandes.demandeEnAttente(connexion, demandeId);
      if (!d || d.statut !== 'en_attente') {
        await connexion.rollback();
        return res.status(409).json({ message: "Cette demande n'est plus en attente (déjà prise, annulée ou refusée) : rafraîchissez la liste." });
      }
      if (String(d.reference).toUpperCase() !== demande.reference) {
        await connexion.rollback();
        return res.status(400).json({ message: `Cette demande porte sur ${d.reference}, pas sur ${demande.reference}.` });
      }
    }

    const disponible = await stockDisponible(connexion);
    if (mode === 'sachet') {
      const type = disponible.find((l) => l.reference.toUpperCase() === demande.reference)?.type;
      if (type && type !== 'connecteur') {
        await connexion.rollback();
        return res.status(400).json({ message: `La sortie par sachet n'existe que pour les connecteurs : ${demande.reference} n'est pas un connecteur.` });
      }
    }
    const sortie = mode === 'sachet'
      ? await choisirCarton(connexion, disponible, demande.reference)
      : calculerSortie(disponible, demande.reference, demande.quantite);
    if (sortie.erreur) {
      const reel = horsNonConformes(await lignesEnStock(connexion)).filter((l) => l.reference.toUpperCase() === demande.reference)
        .reduce((t, l) => t + l.quantite, 0);
      const reserve = reel - (sortie.disponible ?? 0);
      await connexion.rollback();
      return res.status(409).json({
        message: sortie.erreur + (reserve > 0 && sortie.disponible !== undefined ? ` (${reserve} réservé(s) par une autre sortie en préparation)` : ''),
        disponible: sortie.disponible ?? 0,
      });
    }

    const [p] = await connexion.query(
      'INSERT INTO preparations_export (uuid, reference, quantite, destination, mode, utilisateur_id) VALUES (?, ?, ?, ?, ?, ?)',
      [uuid, demande.reference, demande.quantite, destination, mode, req.utilisateur.id]
    );
    let ordre = 0;
    if (mode === 'sachet') await ajouterCarton(connexion, p.insertId, ++ordre, sortie);
    for (const { ligne, quantite } of sortie.prelevements ?? []) {
      await connexion.query(
        `INSERT INTO preparation_lignes (preparation_id, ordre, placement_id, reception_id, lot, date_reception, emplacement, quantite)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [p.insertId, ++ordre, ligne.id, ligne.reception_id, ligne.lot, ligne.date_reception.replace('T', ' '), ligne.emplacement, quantite]
      );
    }
    if (demandeId) await Demandes.prendreDemande(connexion, demandeId, p.insertId, req.utilisateur.id);
    await connexion.commit();
    res.status(201).json(pourTelephone(await chargerPreparation(db, p.insertId)));
  } catch (err) {
    await connexion.rollback();
    next(err);
  } finally {
    await libererStock(connexion);
    connexion.release();
  }
});

// GET /api/mobile/export/en-cours : la sortie en cours du magasinier (pour la reprendre)
router.get('/en-cours', async (req, res, next) => {
  try {
    await expirerPreparations(db);
    const [[p]] = await db.query(
      "SELECT id FROM preparations_export WHERE statut = 'en_cours' AND utilisateur_id = ? ORDER BY id DESC LIMIT 1",
      [req.utilisateur.id]
    );
    res.json(p ? pourTelephone(await chargerPreparation(db, p.id)) : null);
  } catch (err) { next(err); }
});

// GET /api/mobile/export/:id
router.get('/:id', async (req, res, next) => {
  try {
    const p = await chargerPreparation(db, Number(req.params.id));
    verifierProprietaire(p, req.utilisateur);
    res.json(pourTelephone(p));
  } catch (err) { next(err); }
});

// POST /api/mobile/export/:id/annuler : rien ne sort, les produits réservés sont libérés
router.post('/:id/annuler', async (req, res, next) => {
  try {
    const p = await chargerPreparation(db, Number(req.params.id));
    verifierProprietaire(p, req.utilisateur);
    if (p.statut !== 'en_cours') return res.status(409).json({ message: 'Cette sortie est déjà close' });
    await db.query(
      "UPDATE preparations_export SET statut = 'annulee', date_fin = NOW(), motif_fin = ? WHERE id = ? AND statut = 'en_cours'",
      [`Annulée par ${req.utilisateur.matricule}`, p.id]
    );
    // Sortie urgente : le colis posé reste au stock à son emplacement
    await db.query("UPDATE sorties_urgentes SET statut = 'annulee' WHERE preparation_id = ? AND statut = 'posee'", [p.id]);
    // Sortie par sachet : les sachets scannés retournent dans leur carton
    if (p.mode === 'sachet') await CE.remettreSachets(db, [p.id]);
    res.json(pourTelephone(await chargerPreparation(db, p.id)));
  } catch (err) { next(err); }
});

// Administrateur : le produit scanné (même référence, mais autre lot ou autre emplacement que le FIFO)
// est-il libre ici ? Si oui, il est pris et remplace autant de produits du parcours FIFO, les plus récents
// d'abord. Renvoie { quantite, lot, remplaces } ou null (rien de libre : les contrôles habituels s'appliquent).
// Même lot sans le suffixe (« 202698008-2 » quand le FIFO attend « 202698008-1 », tout le monde) : horsFifo false et
// aRemplacer = les prélèvements de ce lot à cet emplacement ; la prise est notée sur la vraie ligne du stock du produit.
async function prendreHorsFifo(connexion, p, ticket, scanne, { horsFifo = true, aRemplacer = null } = {}) {
  const aPrendre = (aRemplacer ?? p.lignes).filter((l) => !l.valide).reduce((t, l) => t + l.quantite - l.preleves, 0);
  if (aPrendre <= 0) return null;

  // Déjà dans cette sortie, ou réservé par une autre sortie en préparation
  const pris = new Map();
  for (const l of p.lignes) pris.set(l.placement_id, (pris.get(l.placement_id) ?? 0) + l.quantite);
  const [autres] = await connexion.query(
    `SELECT l.placement_id, SUM(l.quantite) AS quantite
     FROM preparation_lignes l JOIN preparations_export x ON x.id = l.preparation_id AND x.statut = 'en_cours' AND x.id <> ?
     GROUP BY l.placement_id`,
    [p.id]
  );
  for (const r of autres) pris.set(r.placement_id, (pris.get(r.placement_id) ?? 0) + Number(r.quantite));
  const choisi = (await lignesEnStock(connexion, true))
    .filter((l) => !l.palette_descendue && l.reference.toUpperCase() === p.reference && l.emplacement === scanne && memeLot(l.lot, ticket))
    .map((l) => ({ ...l, libre: l.quantite - (pris.get(l.id) ?? 0) }))
    .filter((l) => l.libre > 0)
    .sort((a, b) => a.date_reception.localeCompare(b.date_reception))[0];
  if (!choisi) return null;
  const quantite = Math.min(ticket.cle ? 1 : ticket.quantite, choisi.libre, aPrendre);

  // Le parcours FIFO est réduit d'autant, en commençant par les produits les plus récents
  const remplaces = [];
  let reste = quantite;
  for (const l of (aRemplacer ?? p.lignes).filter((x) => !x.valide && x.placement_id !== choisi.id).sort((a, b) => b.ordre - a.ordre)) {
    const retire = Math.min(reste, l.quantite - l.preleves);
    if (retire <= 0) continue;
    reste -= retire;
    remplaces.push(`${retire} × lot ${lotSansSuffixe(l.lot)} en ${code(l.emplacement)}`);
    const nouvelle = l.quantite - retire;
    if (nouvelle === 0) {
      await connexion.query('DELETE FROM preparation_lignes WHERE id = ?', [l.id]);
    } else {
      // Les colis déjà pris de cette ligne suffisent : elle est terminée
      await connexion.query(
        'UPDATE preparation_lignes SET quantite = ?, valide = ?, date_validation = IF(?, NOW(), date_validation) WHERE id = ?',
        [nouvelle, nouvelle === l.preleves ? 1 : 0, nouvelle === l.preleves, l.id]
      );
    }
    if (reste <= 0) break;
  }

  // La prise de l'administrateur : ajoutée au même placement s'il est déjà dans la sortie, sinon une nouvelle ligne
  const meme = p.lignes.find((l) => l.placement_id === choisi.id);
  if (meme) {
    await connexion.query(
      'UPDATE preparation_lignes SET quantite = quantite + ?, preleves = preleves + ?, hors_fifo = GREATEST(hors_fifo, ?) WHERE id = ?',
      [quantite, quantite, horsFifo ? 1 : 0, meme.id]
    );
  } else {
    await connexion.query(
      `INSERT INTO preparation_lignes
         (preparation_id, ordre, placement_id, reception_id, lot, date_reception, emplacement, quantite, preleves, valide, hors_fifo, date_validation)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NOW())`,
      [p.id, Math.max(0, ...p.lignes.map((l) => l.ordre)) + 1, choisi.id, choisi.reception_id, choisi.lot,
        choisi.date_reception.replace('T', ' '), choisi.emplacement, quantite, quantite, horsFifo ? 1 : 0]
    );
  }
  return { quantite, lot: choisi.lot, remplaces };
}

// POST /api/mobile/export/:id/scan  { uuid, emplacement, qr, sans_emplacement?, saisie_manuelle? }
// emplacement = QR de l'emplacement (scanné en premier) ; sans_emplacement = produit pas encore rangé
router.post('/:id/scan', operation('export', async (connexion, req) => {
  let p = await chargerPreparation(connexion, Number(req.params.id), true);
  verifierProprietaire(p, req.utilisateur);
  // Règle « étiquette non unique » (page Règles) pour la famille de cette sortie : référence, quantité et lot
  // seulement ; doubles acceptés. Cosses prises sur une place de cartons de cosses : famille « carton de cosses ».
  const placeScannee = lireEmplacement(req.body.emplacement);
  const famille = p.type === 'cosse' && placeScannee && R.typeEmplacement(placeScannee) === 'carton_cosse' ? 'carton_cosse' : p.type;
  const unique = !(await etiquetteLibre(connexion, 'export', famille));
  // Règle « WIP : référence seulement » (page Règles) : sur une place WIP P1, le lot n'est pas contrôlé, et un QR qui ne
  // porte que la référence de la bobine (étiquette « Codice ») suffit : il compte pour une bobine
  const wipSansLot = !!placeScannee && estPlaceWip(placeScannee) && (await wipReferenceSeule(connexion));
  const qrTexte = String(req.body.qr ?? '').trim();
  const referenceSeule = wipSansLot && !/[;|]/.test(qrTexte) && qrTexte.toUpperCase().replace(/\s+/g, ' ') === p.reference.toUpperCase()
    ? { reference: p.reference.toUpperCase(), lot: null, quantite: 1, colis: null, confection: null, suffixe: null, cle: null, wip: true }
    : null;
  const ticket = referenceSeule ?? (unique ? lireTicket(req.body.qr) : sansUnicite(lireTicket(req.body.qr)));
  const base = {
    preparation_id: p.id,
    reference: ticket?.reference ?? null, lot: ticket?.lot ?? null, quantite_ticket: ticket?.quantite ?? null,
    pieces: piecesDuTicket(ticket), // pièces du colis pris (ticket : référence ; pièces ; colis ; lot ; suffixe)
    ticket: ticket?.cle ?? null,
  };
  const restants = () => p.lignes.filter((l) => !l.valide);
  const prevus = () => restants().map((l) => ({ code: l.emplacement, quantite: l.quantite }));
  const repondre = (resultat, donnees) =>
    enregistrer(connexion, req, 'export', resultat, {
      ...base, emplacements_prevus: prevus(), ...donnees, extra: { preparation: pourTelephone(p), ...(donnees.extra ?? {}) },
    });

  if (p.statut !== 'en_cours') {
    return repondre('preparation_close', {
      message: p.statut === 'terminee' ? 'Cette sortie est déjà terminée.' : `Cette sortie est annulée${p.motif_fin ? ' : ' + p.motif_fin : ''}. Recommencez la sortie.`,
    });
  }

  // Emplacement scanné
  let scanne = null;
  if (!req.body.sans_emplacement) {
    scanne = lireEmplacement(req.body.emplacement);
    if (!scanne || !R.emplacementValide(scanne, await capaciteTampon(connexion))) {
      return repondre('emplacement_inconnu', {
        emplacement_scanne: String(req.body.emplacement ?? '').trim().slice(0, 20) || null,
        message: "Ce QR ne correspond à aucun emplacement du magasin. Rescannez l'étiquette de l'emplacement.",
      });
    }
  }
  const donneesScan = { emplacement_scanne: scanne };
  if (!ticket) {
    return repondre('ticket_illisible', { ...donneesScan, message: messageIllisible(req.body.qr) });
  }
  // Sortie par sachet : ce scan est celui du ticket du carton (le sachet vient ensuite : POST /:id/sachet)
  if (p.mode === 'sachet') return ouvrirCarton(connexion, req, p, lireTicket(req.body.qr) ?? ticket, scanne, repondre, donneesScan);

  // Règle « WIP : référence seulement » : une bobine d'une place WIP P1 n'est contrôlée que par sa référence
  const memeProduit = (l) => ticket.reference === p.reference.toUpperCase() && (
    (wipSansLot && l.emplacement === scanne) ||
    (unique ? memeLot(l.lot, ticket) : lotSansSuffixe(l.lot) === lotSansSuffixe(ticket.lot)));

  // Ticket de colis : un même colis n'est pris qu'une fois
  if (ticket.cle) {
    const [[pris]] = await connexion.query(
      `SELECT 1 AS ok FROM controles_mobile
       WHERE preparation_id = ? AND ticket = ? AND resultat IN ('prelevement_ok', 'sortie_terminee') LIMIT 1`,
      [p.id, ticket.cle]
    );
    if (pris) {
      return repondre('deja_traite', { ...donneesScan, message: `Le colis n° ${ticket.colis} est déjà pris pour cette sortie : prenez un autre colis.` });
    }
    // Carton de connecteurs entamé (sachets sortis) : il sort avec ses pièces restantes, sauf s'il sert à une sortie par sachet
    const entame = await CE.cartonEntame(connexion, ticket.cle);
    if (entame) {
      if (await CE.priseParUneAutreSortie(connexion, entame.id, p.id)) {
        return repondre('deja_traite', { ...donneesScan, message: `Le carton n° ${ticket.colis} est ouvert par une sortie par sachet en cours : prenez un autre carton.` });
      }
      base.pieces = entame.pieces;
    }
  }
  const ici = restants().filter((l) => l.emplacement === scanne);
  const ou = (liste) => [...new Set(liste.map((l) => code(l.emplacement)))].join(', ');

  // Tout est prélevé : la sortie est enregistrée comme sur le web, si le stock n'a pas changé
  const terminer = async (avant = '') => {
    const enStock = new Map((await lignesEnStock(connexion, true)).map((l) => [l.id, l]));
    const manquant = p.lignes.find((l) => {
      const s = enStock.get(l.placement_id);
      return !s || s.emplacement !== l.emplacement || s.quantite < l.quantite;
    });
    if (manquant) {
      await connexion.query(
        "UPDATE preparations_export SET statut = 'annulee', date_fin = NOW(), motif_fin = ? WHERE id = ?",
        [`Stock modifié pendant la préparation (${code(manquant.emplacement)}, lot ${manquant.lot})`, p.id]
      );
      p.statut = 'annulee';
      return repondre('stock_modifie', {
        ...donneesScan,
        message: `Le stock a changé pendant la préparation (${code(manquant.emplacement)}, lot ${manquant.lot} : sortie faite depuis le web ?). Rien n'est sorti : remettez les produits et recommencez la sortie.`,
      });
    }
    const prelevements = p.lignes.map((l) => ({ ligne: enStock.get(l.placement_id), quantite: l.quantite }));
    const horsFifo = p.lignes.some((l) => l.hors_fifo);
    const exportId = await enregistrerSortie(connexion, prelevements, {
      quantite: p.quantite, destination: p.destination, utilisateurId: req.utilisateur.id, origine: 'mobile', horsFifo,
    });
    await connexion.query(
      "UPDATE preparations_export SET statut = 'terminee', date_fin = NOW(), export_id = ? WHERE id = ?",
      [exportId, p.id]
    );
    p.statut = 'terminee';
    p.export_id = exportId;
    // Sortie urgente (colis posé pendant la réception de son import) : elle est faite
    const [urgence] = await connexion.query(
      "UPDATE sorties_urgentes SET statut = 'sortie', export_id = ?, date_sortie = NOW() WHERE preparation_id = ? AND statut = 'posee'",
      [exportId, p.id]
    );
    const urgente = urgence.affectedRows > 0;
    // Cosses prises dans un carton neuf (en haut) : les cosses restantes de ce carton doivent descendre tout de suite
    const [prises] = await connexion.query(
      "SELECT ticket, reference, lot, emplacement_scanne AS emplacement FROM controles_mobile WHERE preparation_id = ? AND controle = 'export' AND resultat = 'prelevement_ok' AND ticket IS NOT NULL",
      [p.id]
    );
    // cartons de connecteurs entamés sortis entiers : ils ne sont plus au stock
    await CE.cartonsSortis(connexion, [...prises.map((x) => x.ticket), ticket.cle]);
    // cosses prises dans un carton de la session « Gestion de stock » (tickets pas lus) : leur vrai ticket est noté
    await D.attribuerTickets(connexion, [...prises, { ticket: ticket.cle, reference: ticket.reference, lot: ticket.lot, emplacement: scanne }]);
    const idsDescentes = await D.creerDescentes(connexion, {
      tickets: [...prises.map((x) => x.ticket), ticket.cle], preparationId: p.id, exportId, utilisateurId: req.utilisateur.id,
    });
    const descentes = [];
    for (const id of idsDescentes) descentes.push(await D.vueDescente(connexion, id));
    const restantParPlace = new Map();
    for (const l of enStock.values()) if (l.emplacement) restantParPlace.set(l.emplacement, (restantParPlace.get(l.emplacement) ?? 0) + l.quantite);
    for (const l of p.lignes) if (l.emplacement) restantParPlace.set(l.emplacement, restantParPlace.get(l.emplacement) - l.quantite);
    const liberees = [...new Set(p.lignes.map((l) => l.emplacement).filter((e) => e && restantParPlace.get(e) === 0))];
    return repondre('sortie_terminee', {
      ...donneesScan,
      message: `${avant}Sortie ${urgente ? 'urgente ' : ''}terminée${horsFifo ? ' (hors FIFO)' : ''} : ${p.quantite} × ${p.reference} vers ${p.destination} (export n° ${exportId}).` +
        (liberees.length ? ` Place(s) libérée(s) : ${liberees.join(', ')}.` : '') +
        descentes.map((v) => ` ${D.texteDescente(v)}`).join(''),
      extra: { export_id: exportId, places_liberees: liberees, urgente, descente: descentes[0] ?? null },
    });
  };

  // Administrateur : un autre lot ou un autre emplacement de la même référence, à la place du FIFO
  const priseAdmin = async () => {
    if (!estAdmin(req.utilisateur) || ticket.reference !== p.reference) return null;
    const prise = await prendreHorsFifo(connexion, p, ticket, scanne);
    if (!prise) return null;
    p = await chargerPreparation(connexion, p.id, true);
    donneesScan.reception_id = p.lignes.find((l) => l.hors_fifo && l.emplacement === scanne && l.lot === prise.lot)?.reception_id ?? null;
    const choix = `Hors FIFO : ${prise.quantite} × ${p.reference} lot ${lotSansSuffixe(prise.lot)} pris en ${code(scanne)}` +
      (prise.remplaces.length ? ` à la place de ${prise.remplaces.join(', ')}. ` : '. ');
    if (p.restants > 0) {
      return repondre('prelevement_ok', { ...donneesScan, message: `${choix}Encore ${p.restants} prélèvement(s) : ${ou(restants())}.` });
    }
    return terminer(choix);
  };

  // Aucun prélèvement prévu à cet emplacement
  if (!ici.length) {
    const prise = await priseAdmin();
    if (prise) return prise;
    const ailleurs = restants().find(memeProduit);
    if (ailleurs) {
      return repondre('faux_emplacement', {
        ...donneesScan,
        message: `Ce n'est pas son emplacement : ${ticket.reference} lot ${ticket.lot} est enregistré en ${code(ailleurs.emplacement)}, pas en ${code(scanne)}. Rien n'est sorti.`,
      });
    }
    if (p.lignes.some((l) => l.valide && l.emplacement === scanne && memeProduit(l))) {
      return repondre('deja_traite', { ...donneesScan, message: `Ce prélèvement (${code(scanne)}, lot ${ticket.lot}) est déjà validé.` });
    }
    return repondre('faux_emplacement', {
      ...donneesScan,
      message: `Ce n'est pas le bon emplacement : rien à prendre en ${code(scanne)} pour cette sortie. Allez en ${ou(restants())}.`,
    });
  }

  // Même lot sans le suffixe (« 202698008-2 » au lieu de « 202698008-1 ») : c'est le même lot pour le FIFO. Le produit
  // scanné est pris sur sa propre ligne du stock, à la place du prélèvement prévu de ce lot ici (pas hors FIFO).
  const priseMemeLot = async () => {
    if (!ticket.lot || ticket.reference !== p.reference.toUpperCase()) return null;
    const memes = ici.filter((l) => lotSansSuffixe(l.lot) === lotSansSuffixe(ticket.lot));
    if (!memes.length) return null;
    const prise = await prendreHorsFifo(connexion, p, ticket, scanne, { horsFifo: false, aRemplacer: memes });
    if (!prise) return null;
    p = await chargerPreparation(connexion, p.id, true);
    donneesScan.reception_id = p.lignes.find((l) => l.valide && l.emplacement === scanne && l.lot === prise.lot)?.reception_id ?? null;
    const fait = `${ticket.colis ? `Colis n° ${ticket.colis} pris` : 'Pris'} : ${p.reference} lot ${lotSansSuffixe(prise.lot)} en ${code(scanne)}. `;
    if (p.restants > 0) {
      return repondre('prelevement_ok', { ...donneesScan, message: `${fait}Encore ${p.restants} prélèvement(s) : ${ou(restants())}.` });
    }
    return terminer(fait);
  };

  // Bon emplacement : est-ce le bon produit, et le lot imposé par le FIFO ? Même lot sans le suffixe, sans ligne de stock à
  // lui ici (carton de cosses de plusieurs suffixes, étiquette refaite…) : c'est le prélèvement prévu de ce lot.
  const memeLotPrevu = () => (ticket.lot && ticket.reference === p.reference.toUpperCase()
    ? ici.find((l) => lotSansSuffixe(l.lot) === lotSansSuffixe(ticket.lot)) : null);
  let ligne = ici.find(memeProduit);
  if (!ligne) {
    const memeLotIci = await priseMemeLot();
    if (memeLotIci) return memeLotIci;
    ligne = memeLotPrevu();
  }
  if (!ligne) {
    const prise = await priseAdmin();
    if (prise) return prise;
    const attendus = [...new Set(ici.map((l) => lotSansSuffixe(l.lot)))].join(' ou ');
    const message = ticket.reference !== p.reference
      ? `Mauvais produit : ${ticket.reference} au lieu de ${p.reference}. En ${code(scanne)}, prenez ${p.reference} lot ${attendus}.`
      : `FIFO : le lot ${ticket.lot} n'est pas celui à sortir. En ${code(scanne)}, prenez le lot ${attendus} (${estPlaceWip(scanne) ? 'bobine WIP P1 : elle sort en premier' : 'le plus ancien'}).`;
    return repondre('mauvais_produit', { ...donneesScan, message });
  }

  // Ticket de colis : un scan = un produit pris ; ticket par lot : le prélèvement entier ; mode test : un scan = un produit
  const preleves = ticket.cle || !unique || ticket.wip ? ligne.preleves + 1 : ligne.quantite;
  // mode test : la même étiquette déjà scannée dans cette sortie est acceptée (étiquettes en double), et dite
  let double = '';
  if (!unique) {
    const [[vu]] = await connexion.query(
      "SELECT 1 AS oui FROM controles_mobile WHERE preparation_id = ? AND qr_brut = ? AND resultat = 'prelevement_ok' LIMIT 1",
      [p.id, String(req.body.qr ?? '').slice(0, 500)]
    );
    if (vu) double = 'Étiquette en double (acceptée : étiquette non unique). ';
  }
  const complet = preleves >= ligne.quantite;
  await connexion.query(
    'UPDATE preparation_lignes SET preleves = ?, valide = ?, date_validation = IF(?, NOW(), NULL) WHERE id = ?',
    [preleves, complet ? 1 : 0, complet, ligne.id]
  );
  ligne.preleves = preleves;
  ligne.valide = complet;
  donneesScan.reception_id = ligne.reception_id; // quel colis est sorti (consultation d'un emplacement)
  p.restants = restants().length;

  if (!complet) {
    return repondre('prelevement_ok', {
      ...donneesScan,
      message: `${double}${ticket.colis ? `Colis n° ${ticket.colis} pris` : 'Pris'} : ${preleves}/${ligne.quantite} en ${code(scanne)}. Prenez encore ${ligne.quantite - preleves} colis du lot ${lotSansSuffixe(ligne.lot)} ici.`,
    });
  }

  if (p.restants > 0) {
    return repondre('prelevement_ok', {
      ...donneesScan,
      message: `${double}Prenez ${ligne.quantite} × ${p.reference} lot ${lotSansSuffixe(ligne.lot)} en ${code(scanne)}. Encore ${p.restants} prélèvement(s) : ${ou(restants())}.`,
    });
  }

  return terminer(double);
}));

// ---------- Connecteurs servis par sachet (migration 062) ----------

// 1er temps : le ticket du carton à ouvrir (bon emplacement, lot FIFO, carton déjà entamé d'abord). Le carton est noté
// ouvert pour la sortie : le scan suivant est celui du sachet pris (POST /:id/sachet).
async function ouvrirCarton(connexion, req, p, ticket, scanne, repondre, donneesScan) {
  const refus = (resultat, message) => repondre(resultat, { ...donneesScan, message });
  const ligne = p.lignes.find((l) => !l.valide);
  if (!ligne) return refus('preparation_close', 'Plus rien à prendre pour cette sortie.');
  const ouvert = await CE.parId(connexion, p.carton_ouvert);
  if (ouvert) return refus('deja_traite', `Le carton n° ${ouvert.colis} est déjà ouvert : scannez le ticket du sachet pris (ou « Changer de carton »).`);
  const enCompte = await CE.comptageEnCours(connexion, p.id);
  if (enCompte.sachets) {
    return refus('deja_traite', `Comptage du carton en cours (${enCompte.sachets} sachet(s)) : touchez « Créer le ticket du carton », ou « Annuler le comptage ».`);
  }
  if (!ticket.cle) {
    return refus('ticket_illisible', 'Scannez le ticket du carton, avec son n° de colis (référence ; quantité ; colis ; lot ; suffixe). Pas de ticket de carton de l\'application : touchez « Pas de ticket de carton » et scannez tous les sachets du carton.');
  }
  if (ticket.reference !== p.reference.toUpperCase()) return refus('mauvais_produit', `Mauvais produit : ${ticket.reference} au lieu de ${p.reference}.`);
  if (ligne.emplacement !== scanne) {
    return refus('faux_emplacement', `Ce n'est pas le bon emplacement : le carton à ouvrir est en ${code(ligne.emplacement)}, pas en ${code(scanne)}.`);
  }
  const lot = lotSansSuffixe(ligne.lot);
  if (!lot.split('/').includes(ticket.lot)) {
    return refus('mauvais_produit', `FIFO : le lot ${ticket.lot} n'est pas celui à sortir. En ${code(scanne)}, ouvrez un carton du lot ${lot} (le plus ancien).`);
  }
  let carton = await CE.cartonEntame(connexion, ticket.cle, true);
  if (!carton && (await CE.cartonVide(connexion, ticket.cle))) {
    return refus('deja_traite', `Le carton n° ${ticket.colis} est vide : tous ses sachets sont sortis. Prenez un autre carton.`);
  }
  // carton entamé prévu pour ce prélèvement : on le finit avant d'en ouvrir un autre (administrateur : libre)
  if (ligne.carton_entame_id && carton?.id !== ligne.carton_entame_id && !estAdmin(req.utilisateur)) {
    const prevu = await CE.parId(connexion, ligne.carton_entame_id);
    if (prevu?.statut === 'en_stock') {
      // carton entamé de l'ancienne base, ou aux sachets comptés : il n'est reconnu qu'à son nouveau ticket (page « Tickets connecteurs » du web)
      const aImprimer = (prevu.import_id || prevu.compte_le) && prevu.pieces_imprimees === null;
      const sansTicket = aImprimer
        ? ` Son nouveau ticket n'est pas encore imprimé : imprimez-le (page « Tickets connecteurs » du web), collez-le sur le carton et scannez-le. Ou « Pas de ticket de carton » : comptez ses sachets.`
        : ' Il n\'a pas de ticket de l\'application ? « Pas de ticket de carton » : comptez ses sachets.';
      return refus('mauvais_produit', `Finissez d'abord le carton entamé n° ${prevu.colis} (lot ${prevu.lot}, ${prevu.pieces} pièces restantes) en ${code(prevu.emplacement ?? ligne.emplacement)} avant d'en ouvrir un autre.${sansTicket}`);
    }
  }
  if (carton) {
    const autre = await CE.priseParUneAutreSortie(connexion, carton.id, p.id);
    if (autre) return refus('deja_traite', `Le carton n° ${ticket.colis} est ouvert par une autre sortie en cours (${autre.quantite} × ${autre.reference}) : prenez un autre carton.`);
    if (carton.emplacement !== scanne) await connexion.query('UPDATE cartons_entames SET emplacement = ? WHERE id = ?', [scanne, carton.id]);
  } else {
    const pieces = piecesDuTicket(ticket);
    if (!pieces) return refus('ticket_illisible', `Quantité du carton n° ${ticket.colis} illisible sur son ticket.`);
    carton = await CE.ouvrir(connexion, { ticket, receptionId: ligne.reception_id, emplacement: scanne, pieces, utilisateurId: req.utilisateur.id });
  }
  await connexion.query('UPDATE preparations_export SET carton_ouvert = ? WHERE id = ?', [carton.id, p.id]);
  await connexion.query('UPDATE preparation_lignes SET carton_entame_id = ? WHERE id = ?', [carton.id, ligne.id]);
  const vue = await chargerPreparation(connexion, p.id, true);
  return repondre('carton_ouvert', {
    ...donneesScan, reception_id: ligne.reception_id, pieces: carton.pieces,
    message: `Carton n° ${carton.colis} · lot ${carton.lot} : ${carton.pieces} pièces${carton.pieces < carton.pieces_initiales ? ' (carton entamé)' : ''}. Prenez un sachet et scannez son ticket.`,
    extra: { preparation: pourTelephone(vue) },
  });
}

// Fin d'une sortie par sachet : exports (quantité en sachets), un détail par carton utilisé (1 colis si le carton est
// vide, 0 s'il reste au stock entamé) ; les cartons vides quittent le stock. Si le stock a changé, rien ne sort.
async function terminerSachets(connexion, req, id, repondre, donnees, avant = '') {
  const p = await chargerPreparation(connexion, id, true);
  const [sachets] = await connexion.query('SELECT carton_entame_id, pieces FROM sachets_sortis WHERE preparation_id = ?', [id]);
  const [cartons] = await connexion.query(
    'SELECT id, colis, lot, pieces, statut FROM cartons_entames WHERE id IN (?) ORDER BY id', [[0, ...new Set(sachets.map((s) => s.carton_entame_id))]]
  );
  const parCarton = new Map(cartons.map((c) => [c.id, c]));
  const utilisees = p.lignes.filter((l) => l.preleves > 0);
  const vide = (l) => parCarton.get(l.carton_entame_id)?.statut === 'vide';
  const enStock = new Map((await lignesEnStock(connexion, true)).map((l) => [l.id, l]));
  const aRetirer = new Map(); // carton vide : un colis de moins sur sa ligne de stock
  for (const l of utilisees) if (vide(l)) aRetirer.set(l.placement_id, (aRetirer.get(l.placement_id) ?? 0) + 1);
  const manquant = utilisees.find((l) => aRetirer.has(l.placement_id) && !(enStock.get(l.placement_id)?.quantite >= aRetirer.get(l.placement_id)));
  if (manquant) {
    await connexion.query(
      "UPDATE preparations_export SET statut = 'annulee', date_fin = NOW(), motif_fin = ? WHERE id = ?",
      [`Stock modifié pendant la préparation (${code(manquant.emplacement)}, lot ${manquant.lot})`, id]
    );
    await CE.remettreSachets(connexion, [id]);
    return repondre('stock_modifie', {
      ...donnees,
      message: `Le stock a changé pendant la préparation (${code(manquant.emplacement)}, lot ${lotSansSuffixe(manquant.lot)} : sortie faite depuis le web ?). Rien n'est sorti : remettez les sachets dans leur carton et recommencez la sortie.`,
      extra: { preparation: pourTelephone(await chargerPreparation(connexion, id, true)) },
    });
  }
  const total = sachets.reduce((t, s) => t + Number(s.pieces), 0);
  const [e] = await connexion.query(
    `INSERT INTO exports (reference, type, taille_bobine, quantite, unite, destination, origine, hors_fifo, utilisateur_id)
     VALUES (?, 'connecteur', NULL, ?, 'sachet', ?, 'mobile', 0, ?)`,
    [p.reference, sachets.length, p.destination, req.utilisateur.id]
  );
  for (const l of utilisees) {
    await connexion.query(
      'INSERT INTO export_details (export_id, reception_id, lot, date_reception, emplacement, quantite) VALUES (?, ?, ?, ?, ?, ?)',
      [e.insertId, l.reception_id, l.lot, l.date_reception.replace('T', ' '), l.emplacement, vide(l) ? 1 : 0]
    );
  }
  for (const [placementId, q] of aRetirer) {
    if (enStock.get(placementId).quantite <= q) await connexion.query('DELETE FROM placements WHERE id = ?', [placementId]);
    else await connexion.query('UPDATE placements SET quantite = quantite - ? WHERE id = ?', [q, placementId]);
  }
  await connexion.query('UPDATE sachets_sortis SET export_id = ? WHERE preparation_id = ?', [e.insertId, id]);
  await connexion.query(
    "UPDATE preparations_export SET statut = 'terminee', date_fin = NOW(), export_id = ?, carton_ouvert = NULL, quantite = ? WHERE id = ?",
    [e.insertId, sachets.length, id]
  );
  // places libérées par les cartons vides
  const restantParPlace = new Map();
  for (const l of enStock.values()) if (l.emplacement) restantParPlace.set(l.emplacement, (restantParPlace.get(l.emplacement) ?? 0) + l.quantite);
  for (const [placementId, q] of aRetirer) {
    const s = enStock.get(placementId);
    if (s.emplacement) restantParPlace.set(s.emplacement, restantParPlace.get(s.emplacement) - q);
  }
  const liberees = [...new Set([...aRetirer.keys()].map((pid) => enStock.get(pid).emplacement).filter((x) => x && restantParPlace.get(x) === 0))];
  const vides = cartons.filter((c) => c.statut === 'vide');
  const aImprimer = cartons.filter((c) => c.statut === 'en_stock');
  return repondre('sortie_terminee', {
    ...donnees,
    message: `${avant}Sortie terminée : ${sachets.length} sachet(s) de ${p.reference} (${total} pièces) vers ${p.destination} (export n° ${e.insertId}).` +
      (aImprimer.length ? ` Nouveau ticket à imprimer (page « Tickets connecteurs » du web) : ${aImprimer.map((c) => `carton n° ${c.colis}, ${c.pieces} pièces`).join(' ; ')}.` : '') +
      (vides.length ? ` Carton(s) vide(s) n° ${vides.map((c) => c.colis).join(', ')} : il(s) quitte(nt) le stock, jetez-le(s).` : '') +
      (liberees.length ? ` Place(s) libérée(s) : ${liberees.join(', ')}.` : ''),
    extra: {
      export_id: e.insertId, places_liberees: liberees, preparation: pourTelephone(await chargerPreparation(connexion, id, true)),
      cartons_a_imprimer: aImprimer.map((c) => ({ colis: c.colis, lot: c.lot, pieces: c.pieces })),
    },
  });
}

// POST /api/mobile/export/:id/sachet  { uuid, qr, saisie_manuelle? } : 2e temps, le ticket du sachet pris dans le carton
// ouvert. Le carton garde quantité − pièces du sachet (nouveau ticket à imprimer) ; vide, il quittera le stock. Carton
// vide et sachets encore à prendre : le carton suivant (FIFO). Le dernier sachet termine la sortie.
router.post('/:id/sachet', operation('export', async (connexion, req) => {
  let p = await chargerPreparation(connexion, Number(req.params.id), true);
  verifierProprietaire(p, req.utilisateur);
  // règle « étiquette non unique » (page Règles) : sachets aux tickets identiques acceptés
  const unique = !(await etiquetteLibre(connexion, 'export', 'connecteur'));
  const lu = lireTicket(req.body.qr);
  const ticket = unique ? lu : sansUnicite(lu);
  const carton = await CE.parId(connexion, p.carton_ouvert, true);
  const base = {
    preparation_id: p.id, reference: ticket?.reference ?? null, lot: ticket?.lot ?? null, quantite_ticket: ticket?.quantite ?? null,
    pieces: piecesDuTicket(ticket), ticket: ticket?.cle ?? null, emplacement_scanne: carton?.emplacement ?? null,
  };
  const repondre = (resultat, donnees) =>
    enregistrer(connexion, req, 'export', resultat, { ...base, ...donnees, extra: { preparation: pourTelephone(p), ...(donnees.extra ?? {}) } });

  if (p.statut !== 'en_cours') {
    return repondre('preparation_close', {
      message: p.statut === 'terminee' ? 'Cette sortie est déjà terminée.' : `Cette sortie est annulée${p.motif_fin ? ' : ' + p.motif_fin : ''}. Recommencez la sortie.`,
    });
  }
  if (p.mode !== 'sachet') throw erreur(409, "Cette sortie se fait par carton : scannez l'emplacement puis le ticket du carton.");
  if (!carton) throw erreur(409, "Scannez d'abord l'étiquette de l'emplacement, puis le ticket du carton.");
  if (!ticket) return repondre('ticket_illisible', { message: messageIllisible(req.body.qr) });
  const pieces = piecesDuTicket(ticket);
  // le ticket du carton rescanné par erreur (même clé et une quantité du carton)
  if (lu?.cle === carton.ticket && [carton.pieces, carton.pieces_initiales, carton.pieces_imprimees].includes(piecesDuTicket(lu))) {
    return repondre('mauvais_produit', { message: `C'est le ticket du carton n° ${carton.colis} : scannez le ticket du sachet pris dans ce carton.` });
  }
  if (ticket.reference !== p.reference.toUpperCase()) {
    return repondre('mauvais_produit', { message: `Mauvais produit : ${ticket.reference} au lieu de ${p.reference}. Prenez un sachet du carton n° ${carton.colis}.` });
  }
  if (lotSansSuffixe(ticket.lot) !== carton.lot) {
    return repondre('mauvais_produit', { message: `Ce sachet est du lot ${ticket.lot}, pas du lot du carton n° ${carton.colis} (${carton.lot}) : remettez-le et prenez un sachet de ce carton.` });
  }
  if (!pieces) return repondre('ticket_illisible', { message: 'Quantité du sachet illisible sur son ticket.' });
  if (unique && ticket.cle) {
    const [[deja]] = await connexion.query('SELECT 1 AS oui FROM sachets_sortis WHERE ticket = ? LIMIT 1', [ticket.cle]);
    if (deja) return repondre('deja_traite', { message: `Ce sachet (n° ${ticket.colis}) est déjà sorti : prenez un autre sachet.` });
    // carton dont les sachets ont été comptés : le sachet doit être un de ceux-là (le stock du carton reste juste)
    const [[compte]] = await connexion.query(
      'SELECT COUNT(*) AS n, COALESCE(SUM(ticket = ?), 0) AS ici FROM sachets_comptes WHERE carton_entame_id = ?', [ticket.cle, carton.id]
    );
    if (Number(compte.n) && !Number(compte.ici)) {
      return repondre('mauvais_produit', { message: `Ce sachet (n° ${ticket.colis}) n'a pas été compté dans le carton n° ${carton.colis} : remettez-le et prenez un sachet de ce carton.` });
    }
  }
  if (pieces > carton.pieces) {
    return repondre('mauvais_produit', { message: `Le carton n° ${carton.colis} n'a plus que ${carton.pieces} pièces : un sachet de ${pieces} pièces ne peut pas en sortir. Vérifiez le ticket du sachet.` });
  }

  const apres = carton.pieces - pieces;
  await CE.changerPieces(connexion, carton, apres);
  await connexion.query(
    `INSERT INTO sachets_sortis (preparation_id, carton_entame_id, ticket, qr, pieces, pieces_carton_avant, pieces_carton_apres, utilisateur_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [p.id, carton.id, ticket.cle, String(req.body.qr ?? '').trim().slice(0, 500), pieces, carton.pieces, apres, req.utilisateur.id]
  );
  const ligne = p.lignes.find((l) => !l.valide && l.carton_entame_id === carton.id) ?? p.lignes.find((l) => !l.valide);
  await connexion.query(
    'UPDATE preparation_lignes SET preleves = preleves + 1, valide = ?, date_validation = IF(?, NOW(), date_validation) WHERE id = ?',
    [apres === 0 ? 1 : 0, apres === 0, ligne.id]
  );
  if (apres === 0) await connexion.query('UPDATE preparations_export SET carton_ouvert = NULL WHERE id = ?', [p.id]);
  const [[{ n }]] = await connexion.query('SELECT COUNT(*) AS n FROM sachets_sortis WHERE preparation_id = ?', [p.id]);
  const pris = Number(n);
  const donnees = { reception_id: ligne.reception_id, pieces };
  const fait = `Sachet pris (${pieces} pièces). `;
  if (pris >= p.quantite) return terminerSachets(connexion, req, p.id, repondre, donnees, fait);
  const encore = p.quantite - pris;
  if (apres > 0) {
    p = await chargerPreparation(connexion, p.id, true);
    return repondre('prelevement_ok', {
      ...donnees,
      message: `${fait}Carton n° ${carton.colis} : il reste ${apres} pièces, son nouveau ticket est à imprimer (page « Tickets connecteurs » du web). Encore ${encore} sachet(s) : scannez le sachet suivant.`,
      extra: { titre: 'Sachet pris', preparation: pourTelephone(p) },
    });
  }
  // carton vide : le carton suivant (FIFO, un carton entamé d'abord)
  const videCarton = `Le carton n° ${carton.colis} est vide : il quittera le stock, jetez-le. `;
  const suivant = await choisirCarton(connexion, await stockDisponible(connexion), p.reference.toUpperCase());
  if (suivant.erreur) {
    return terminerSachets(connexion, req, p.id, repondre, donnees, `${fait}Plus de carton de ${p.reference} au stock : la sortie s'arrête à ${pris} sachet(s). `);
  }
  await ajouterCarton(connexion, p.id, Math.max(0, ...p.lignes.map((l) => l.ordre)) + 1, suivant);
  p = await chargerPreparation(connexion, p.id, true);
  const prochain = suivant.carton
    ? `le carton entamé n° ${suivant.carton.colis} (${suivant.carton.pieces} pièces)`
    : `un carton du lot ${lotSansSuffixe(suivant.ligne.lot)}`;
  return repondre('prelevement_ok', {
    ...donnees,
    message: `${fait}${videCarton}Encore ${encore} sachet(s) : allez en ${code(suivant.ligne.emplacement)} et ouvrez ${prochain}.`,
    extra: { titre: 'Sachet pris', preparation: pourTelephone(p) },
  });
}));

// ---------- Carton sans ticket de carton de l'application (migration 065) ----------
// « Pas de ticket de carton » : le magasinier scanne TOUS les sachets du carton (à l'emplacement du prélèvement, lot
// FIFO, un seul lot) ; « Créer le ticket du carton » : pièces = somme des sachets comptés. Le carton entamé prévu à ce
// prélèvement (sans son ticket) est recompté ; sinon un nouveau carton entamé est créé (n° de colis 9xxxxx). Son
// ticket s'imprime sur la page « Tickets connecteurs » du web ; le magasinier le colle, le scanne (POST
// /:id/scan), puis scanne les sachets servis : seuls les sachets comptés sortent de ce carton.

// POST /api/mobile/export/:id/compter-sachet  { uuid, emplacement, qr, saisie_manuelle? } : un sachet du carton compté
router.post('/:id/compter-sachet', operation('export', async (connexion, req) => {
  let p = await chargerPreparation(connexion, Number(req.params.id), true);
  verifierProprietaire(p, req.utilisateur);
  const unique = !(await etiquetteLibre(connexion, 'export', 'connecteur'));
  const lu = lireTicket(req.body.qr);
  const ticket = unique ? lu : sansUnicite(lu);
  const scanne = lireEmplacement(req.body.emplacement);
  const base = {
    preparation_id: p.id, reference: ticket?.reference ?? null, lot: ticket?.lot ?? null, quantite_ticket: ticket?.quantite ?? null,
    pieces: piecesDuTicket(ticket), ticket: ticket?.cle ?? null, emplacement_scanne: scanne,
  };
  const repondre = (resultat, donnees) =>
    enregistrer(connexion, req, 'export', resultat, { ...base, ...donnees, extra: { preparation: pourTelephone(p), ...(donnees.extra ?? {}) } });

  if (p.statut !== 'en_cours') {
    return repondre('preparation_close', {
      message: p.statut === 'terminee' ? 'Cette sortie est déjà terminée.' : `Cette sortie est annulée${p.motif_fin ? ' : ' + p.motif_fin : ''}. Recommencez la sortie.`,
    });
  }
  if (p.mode !== 'sachet') throw erreur(409, 'Le comptage d\'un carton ne sert qu\'aux sorties par sachet.');
  const ouvert = await CE.parId(connexion, p.carton_ouvert);
  if (ouvert) return repondre('deja_traite', { message: `Le carton n° ${ouvert.colis} est déjà ouvert : scannez le sachet pris (ou « Changer de carton »).` });
  const ligne = p.lignes.find((l) => !l.valide);
  if (!ligne) return repondre('preparation_close', { message: 'Plus rien à prendre pour cette sortie.' });
  if (!scanne || ligne.emplacement !== scanne) {
    return repondre('faux_emplacement', { message: `Comptez le carton à son emplacement : ${code(ligne.emplacement)}${scanne ? `, pas ${code(scanne)}` : ''}. Scannez d'abord l'étiquette de l'emplacement.` });
  }
  if (!ticket) return repondre('ticket_illisible', { message: messageIllisible(req.body.qr) });
  // le ticket d'un carton de l'application, scanné à la place d'un sachet
  const carton = lu?.cle ? await CE.cartonEntame(connexion, lu.cle) : null;
  if (carton) {
    return repondre('mauvais_produit', { message: `C'est le ticket du carton n° ${carton.colis} : ce carton a déjà son ticket. Touchez « Annuler le comptage » et scannez ce ticket comme ticket du carton.` });
  }
  if (ticket.reference !== p.reference.toUpperCase()) {
    return repondre('mauvais_produit', { message: `Mauvais produit : ${ticket.reference} au lieu de ${p.reference}. Ce sachet n'est pas de ce carton.` });
  }
  const lots = lotSansSuffixe(ligne.lot).split('/');
  const lot = lotSansSuffixe(ticket.lot);
  if (!lots.includes(lot)) {
    return repondre('mauvais_produit', { message: `FIFO : ce sachet est du lot ${lot}. En ${code(scanne)}, le carton à ouvrir est du lot ${lots.join(' ou ')} (le plus ancien).` });
  }
  const pieces = piecesDuTicket(ticket);
  if (!pieces) return repondre('ticket_illisible', { message: 'Quantité du sachet illisible sur son ticket.' });
  const avant = await CE.comptageEnCours(connexion, p.id);
  if (avant.sachets && avant.lot !== lot) {
    return repondre('mauvais_produit', { message: `Ce sachet est du lot ${lot}, les sachets déjà comptés du lot ${avant.lot} : un carton n'a qu'un lot. Remettez-le.` });
  }
  if (unique && ticket.cle) {
    const [[ici]] = await connexion.query(
      'SELECT 1 AS oui FROM sachets_comptes WHERE preparation_id = ? AND carton_entame_id IS NULL AND ticket = ? LIMIT 1', [p.id, ticket.cle]
    );
    if (ici) return repondre('deja_traite', { message: `Ce sachet (n° ${ticket.colis}) est déjà compté : scannez le sachet suivant.` });
    const [[sorti]] = await connexion.query('SELECT 1 AS oui FROM sachets_sortis WHERE ticket = ? LIMIT 1', [ticket.cle]);
    if (sorti) return repondre('deja_traite', { message: `Ce sachet (n° ${ticket.colis}) est déjà sorti du stock : il ne compte pas dans ce carton.` });
    // déjà compté dans un autre carton au stock (le carton prévu ici, recompté, est accepté)
    const [[ailleurs]] = await connexion.query(
      `SELECT ce.colis, ce.emplacement FROM sachets_comptes s JOIN cartons_entames ce ON ce.id = s.carton_entame_id
       WHERE s.ticket = ? AND ce.statut = 'en_stock' AND ce.id <> ? LIMIT 1`,
      [ticket.cle, ligne.carton_entame_id ?? 0]
    );
    if (ailleurs) return repondre('deja_traite', { message: `Ce sachet (n° ${ticket.colis}) est compté dans le carton n° ${ailleurs.colis} (${code(ailleurs.emplacement)}) : il n'est pas de ce carton.` });
  }
  await connexion.query(
    `INSERT INTO sachets_comptes (preparation_id, ticket, qr, reference, lot, suffixe, pieces, utilisateur_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [p.id, ticket.cle, String(req.body.qr ?? '').trim().slice(0, 500), ticket.reference, lot, ticket.suffixe ?? null, pieces, req.utilisateur.id]
  );
  p = await chargerPreparation(connexion, p.id, true);
  const n = avant.sachets + 1;
  return repondre('sachet_compte', {
    reception_id: ligne.reception_id,
    message: `Sachet compté (${pieces} pièces). Carton : ${n} sachet(s), ${avant.pieces + pieces} pièces. Scannez le sachet suivant ; tous comptés : « Créer le ticket du carton ».`,
    extra: { preparation: pourTelephone(p) },
  });
}));

// POST /api/mobile/export/:id/creer-carton  { uuid } : le ticket du carton, avec les sachets comptés
router.post('/:id/creer-carton', operation('export', async (connexion, req) => {
  let p = await chargerPreparation(connexion, Number(req.params.id), true);
  verifierProprietaire(p, req.utilisateur);
  const repondre = (resultat, donnees) =>
    enregistrer(connexion, req, 'export', resultat, { preparation_id: p.id, reference: p.reference, ...donnees, extra: { preparation: pourTelephone(p), ...(donnees.extra ?? {}) } });
  if (p.statut !== 'en_cours') return repondre('preparation_close', { message: 'Cette sortie est close : rien n\'est créé.' });
  if (p.mode !== 'sachet') throw erreur(409, 'Le comptage d\'un carton ne sert qu\'aux sorties par sachet.');
  if (p.carton_ouvert) throw erreur(409, 'Un carton est déjà ouvert pour cette sortie.');
  const ligne = p.lignes.find((l) => !l.valide);
  if (!ligne) return repondre('preparation_close', { message: 'Plus rien à prendre pour cette sortie.' });
  const [comptes] = await connexion.query(
    'SELECT id, lot, suffixe, pieces FROM sachets_comptes WHERE preparation_id = ? AND carton_entame_id IS NULL ORDER BY id FOR UPDATE', [p.id]
  );
  if (!comptes.length) throw erreur(409, 'Aucun sachet compté : scannez d\'abord tous les sachets du carton.');
  const total = comptes.reduce((s, c) => s + Number(c.pieces), 0);
  const lot = comptes[0].lot;
  // le carton entamé prévu à ce prélèvement, sans son ticket : il est recompté (même ticket, nouvelle quantité)
  const prevu = ligne.carton_entame_id ? await CE.parId(connexion, ligne.carton_entame_id, true) : null;
  const recompte = !!prevu && prevu.statut === 'en_stock' && prevu.lot === lot && !(await CE.priseParUneAutreSortie(connexion, prevu.id, p.id));
  let id;
  if (recompte) {
    // le nouveau comptage remplace l'ancien : seuls les sachets comptés maintenant sortent de ce carton
    await connexion.query('DELETE FROM sachets_comptes WHERE carton_entame_id = ?', [prevu.id]);
    await CE.recompter(connexion, prevu, total, req.utilisateur.id, ligne.emplacement);
    id = prevu.id;
  } else {
    const [[r]] = await connexion.query('SELECT pieces_par_colis FROM receptions WHERE id = ?', [ligne.reception_id]);
    id = await CE.creerAvecTicket(connexion, {
      reference: p.reference.toUpperCase(), lot: `${lot}-${comptes[0].suffixe ?? '1'}`, receptionId: ligne.reception_id, emplacement: ligne.emplacement,
      piecesInitiales: r?.pieces_par_colis ?? total, pieces: total, utilisateurId: req.utilisateur.id, compte: true,
    });
    await connexion.query('UPDATE preparation_lignes SET carton_entame_id = ? WHERE id = ?', [id, ligne.id]);
  }
  await connexion.query('UPDATE sachets_comptes SET carton_entame_id = ? WHERE preparation_id = ? AND carton_entame_id IS NULL', [id, p.id]);
  const c = await CE.parId(connexion, id);
  p = await chargerPreparation(connexion, p.id, true);
  const ecart = recompte && Number(prevu.pieces) !== total ? ` (l'application en comptait ${prevu.pieces} : stock corrigé)` : '';
  return repondre('carton_compte', {
    lot, pieces: total, ticket: c.ticket, emplacement_scanne: ligne.emplacement, reception_id: ligne.reception_id,
    message: `Ticket du carton n° ${c.colis} ${recompte ? 'refait' : 'créé'} : ${comptes.length} sachet(s), ${total} pièces${ecart}. `
      + 'Imprimez-le (page « Tickets connecteurs » du web), collez-le sur le carton, puis scannez-le.',
    extra: { preparation: pourTelephone(p), carton_cree: { colis: c.colis, pieces: c.pieces, qr: c.qr } },
  });
}));

// POST /api/mobile/export/:id/compter-annuler : le comptage en cours est abandonné (rien n'est créé)
router.post('/:id/compter-annuler', async (req, res, next) => {
  const connexion = await db.getConnection();
  try {
    await verrouillerStock(connexion);
    await connexion.beginTransaction();
    const p = await chargerPreparation(connexion, Number(req.params.id), true);
    verifierProprietaire(p, req.utilisateur);
    await connexion.query('DELETE FROM sachets_comptes WHERE preparation_id = ? AND carton_entame_id IS NULL', [p.id]);
    await connexion.commit();
    res.json(pourTelephone(await chargerPreparation(db, p.id)));
  } catch (err) {
    await connexion.rollback();
    next(err);
  } finally {
    await libererStock(connexion);
    connexion.release();
  }
});

// POST /api/mobile/export/:id/changer-carton : le carton ouvert n'est pas le bon (aucun sachet pris dedans). Un carton
// seulement ouvert est oublié ; un carton déjà entamé reste celui à finir.
router.post('/:id/changer-carton', async (req, res, next) => {
  const connexion = await db.getConnection();
  try {
    await verrouillerStock(connexion);
    await connexion.beginTransaction();
    const p = await chargerPreparation(connexion, Number(req.params.id), true);
    verifierProprietaire(p, req.utilisateur);
    if (p.statut !== 'en_cours' || p.mode !== 'sachet' || !p.carton_ouvert) throw erreur(409, 'Aucun carton ouvert pour cette sortie.');
    const [[s]] = await connexion.query('SELECT COUNT(*) AS n FROM sachets_sortis WHERE preparation_id = ? AND carton_entame_id = ?', [p.id, p.carton_ouvert]);
    if (Number(s.n) > 0) throw erreur(409, 'Des sachets de ce carton sont déjà scannés : finissez-le, ou annulez la sortie.');
    const c = await CE.parId(connexion, p.carton_ouvert, true);
    await connexion.query('UPDATE preparations_export SET carton_ouvert = NULL WHERE id = ?', [p.id]);
    // carton seulement ouvert (pas un carton entamé importé de l'ancienne base, ni un carton aux sachets comptés) : oublié
    if (c && c.pieces === c.pieces_initiales && c.pieces_imprimees === null && !c.import_id && !c.compte_le) {
      await connexion.query('UPDATE preparation_lignes SET carton_entame_id = NULL WHERE preparation_id = ? AND carton_entame_id = ? AND valide = 0', [p.id, c.id]);
      await connexion.query('DELETE FROM cartons_entames WHERE id = ? AND NOT EXISTS (SELECT 1 FROM sachets_sortis s WHERE s.carton_entame_id = ?)', [c.id, c.id]);
    }
    await connexion.commit();
    res.json(pourTelephone(await chargerPreparation(db, p.id)));
  } catch (err) {
    await connexion.rollback();
    next(err);
  } finally {
    await libererStock(connexion);
    connexion.release();
  }
});

module.exports = router;
