// Session « Gestion de stock » sur le mobile (migration 052, décision du 2026-12-09).
// Pour mettre le stock réel du magasin dans l'application : les produits posés sur un emplacement sont scannés, puis
// l'étiquette de l'emplacement (à la fin, décision du 2026-12-25 : plus rapide) : tout entre au stock à cet emplacement.
// Compte « gestion de stock » (plusieurs téléphones à la fois) et administrateur seulement.
//
//   GET  /api/mobile/gestion-stock/emplacements/:code   l'emplacement scanné et ce que l'application y a déjà
//   POST /api/mobile/gestion-stock/lire { qr }          ce que dit un QR (ticket vert, étiquette de carton, sinon rien)
//                                                       et s'il a déjà été scanné (étiquettes en double)
//   POST /api/mobile/gestion-stock/verifier { produits }         à chaque produit scanné : les produits de la liste
//                                                       peuvent-ils aller ensemble sur un même emplacement ? (sans rien enregistrer)
//   POST /api/mobile/gestion-stock/verifier { code, produits }   les règles du magasin pour cet emplacement
//   POST /api/mobile/gestion-stock/emplacements/:code   { envoi, produits: [...] }  étiquette de l'emplacement scannée à
//                                                       la fin : produits ajoutés au stock
//
// Règles du magasin (décision du 2026-12-25) : à chaque produit scanné, la liste seule (l'emplacement n'est pas encore
// connu) : une seule taille de bobine, 6 petites / 2 moyennes / 1 grande au plus, 10 cosses plates, axiales 12 seules,
// 6 avec 1 à 5 plates ou 3 avec 6 à 10 plates, familles
// qui ne vont pas ensemble, carton en double. À l'étiquette de l'emplacement, tout comme partout (rangement.js,
// verifierPlan), avec ce qui y est déjà : niveau de chaque famille, places bloquées, 6 petites / 2 moyennes / 1 grande bobine par
// palette (une seule taille), 10 cosses plates, axiales (12 seules, 6 ou 3 selon les plates), palette de cartons de cosses ou de connecteurs seule sur
// son emplacement, places réservées, règle « rangement libre » de la page Règles. Refusé : rien n'est enregistré.
// Une étiquette déjà scannée (le téléphone a demandé confirmation), un ticket manuel ou un QR inconnu restent acceptés.
//   - Bobine sur une place WIP P1 (niveau 0 des blocs E à G) : bobine WIP P1, niveau 1, 2 ou 3 choisi (comme au
//     « Retour WIP P1 », table retours_wip ; le téléphone le demande quand l'emplacement scanné est une place WIP) ;
//     elle sort en premier.
//   - Carton de cosses : l'étiquette du carton (QR de l'application : référence, lot(s), pièces, date) ; le nombre de
//     cosses est tapé une fois (par lot). Le carton devient un vrai carton sur une palette de cartons de cosses
//     (celle déjà posée sur l'emplacement, sinon une nouvelle) : « Ranger le magasin », l'export (carton ouvert, cosses
//     restantes descendues) et les produits non conformes le traitent comme les autres cartons. Le ticket de ses
//     cosses n'est pas lu : chaque cosse a l'identifiant « REF|lot|1000000+n » ; à l'export, le vrai ticket pris dans
//     ce carton remplace un de ces identifiants (descentes.js, attribuerTickets).
//   - Connecteurs : sur une palette de connecteurs (celle de l'emplacement, sinon une nouvelle), références et lots
//     mélangés ; chaque connecteur garde son ticket (« Ranger le magasin » le retrouve).
// Les produits vont sur les lignes de l'import « GESTION-STOCK-AAAA-MM-JJ » du jour (au stock) ; le reste de
// l'application (export FIFO, rangement, vérification…) les traite comme le reste du stock.
const express = require('express');
const db = require('../db');
const R = require('../rangement');
const C = require('../cartons');
const K = require('../deplacer-cartons');
const D = require('../descentes');
const { verrouillerStock, libererStock } = require('../verrou-stock');
const { lignesEnStock, poserQuantite } = require('./stock');
const { capaciteTampon } = require('../parametres');
const { enregistrerMouvements } = require('../historique');
const { typesDuCatalogue, normaliserReference } = require('../articles');
const { lireTicket, lireEmplacement } = require('../ticket');
const { nomEmplacement, estPlaceWip } = require('../plan');
const G = require('./mobile-ranger').outils;

const router = express.Router();
const refus = (status, message) => Object.assign(new Error(message), { status });

const FAMILLES = ['bobine', 'cosse', 'carton_cosse', 'connecteur'];
const LIBELLES = { bobine: ['bobine', 'bobines'], cosse: ['cosse', 'cosses'], carton_cosse: ['carton de cosses', 'cartons de cosses'], connecteur: ['connecteur', 'connecteurs'] };
const MAX_PRODUITS = 500;
const MAX_QUANTITE = 1000000;
const MAX_COSSES_CARTON = 10000;
// Nouvelle palette (pas encore créée) dans le contrôle des règles : cartons de cosses, connecteurs
const NOUVELLE_PALETTE = { carton_cosse: -1, connecteur: -2 };

async function codeValide(connexion, brut) {
  const code = lireEmplacement(brut);
  if (!code || !R.emplacementValide(code, await capaciteTampon(connexion))) throw refus(400, `« ${String(brut).slice(0, 30)} » n'est pas un emplacement du magasin.`);
  return code;
}

// GET /emplacements/:code
router.get('/emplacements/:code', async (req, res, next) => {
  try {
    const code = await codeValide(db, req.params.code);
    const contenu = (await lignesEnStock(db)).filter((l) => l.emplacement === code)
      .map((l) => ({ reference: l.reference, lot: l.lot, type: l.type, quantite: Number(l.quantite) }));
    res.json({ code, nom: nomEmplacement(code), niveau: R.lireCode(code)?.niveau ?? null, tampon: R.estTampon(code), type: R.typeEmplacement(code), wip: estPlaceWip(code), contenu });
  } catch (err) { next(err); }
});

// Emplacement où ce carton est au stock ; null s'il n'y est pas (stock vidé, ou jamais rangé)
async function emplacementDuCarton(connexion, k) {
  if (k.statut !== 'range' || !k.emplacement || !k.palette_id) return null;
  const [[ici]] = await connexion.query(
    'SELECT 1 AS oui FROM placements WHERE palette_cosses_id = ? AND emplacement = ? AND quantite > 0 LIMIT 1',
    [k.palette_id, k.emplacement]
  );
  return ici ? k.emplacement : null;
}

// Lecture d'un QR : { sorte, reference, lot, quantite, colis } ; null si l'application ne le comprend pas
async function lireQr(connexion, qr) {
  const carton = C.lireEtiquetteCarton(qr);
  if (carton) {
    const lots = carton.lot.split('/').map((x) => x.trim()).filter(Boolean);
    // carton connu de l'application : ses cosses restantes, par lot (proposées) ; sinon le nombre est tapé
    const [[k]] = await connexion.query(`${C.SELECT_CARTON} WHERE c.date_etiquette = ?`, [carton.date]);
    const restantes = k ? await D.cossesRestantes(connexion, k.id) : [];
    const parLot = new Map(lots.map((l) => [l, 0]));
    for (const x of restantes) parLot.set(x.lot, (parLot.get(x.lot) ?? 0) + 1);
    const ou = k ? await emplacementDuCarton(connexion, k) : null;
    return {
      sorte: 'carton', reference: carton.reference, lot: lots[0] ?? carton.lot, lots: [...parLot].map(([lot, n]) => ({ lot, quantite: restantes.length ? n : null })),
      quantite: restantes.length || null, pieces: carton.pieces, colis: null, numero: k?.numero ?? null,
      en_stock: ou ? { code: ou, nom: nomEmplacement(ou) } : null,
    };
  }
  const t = lireTicket(qr);
  if (t) return { sorte: t.cle ? 'ticket' : 'lot', reference: normaliserReference(t.reference), lot: t.suffixe ? `${t.lot}-${t.suffixe}` : t.lot, quantite: t.cle ? 1 : t.quantite, colis: t.colis, pieces: t.confection };
  return null;
}

// POST /lire { qr }
router.post('/lire', async (req, res, next) => {
  try {
    const qr = String(req.body?.qr ?? '').trim().slice(0, 500);
    if (!qr) throw refus(400, 'QR vide');
    const lecture = await lireQr(db, qr);
    const [deja] = await db.query(
      `SELECT s.emplacement, DATE_FORMAT(s.date_saisie, '%Y-%m-%dT%H:%i:%s') AS date, u.matricule
       FROM saisies_stock s LEFT JOIN utilisateurs u ON u.id = s.utilisateur_id WHERE s.qr = ? ORDER BY s.id DESC LIMIT 5`,
      [qr]
    );
    res.json({ lecture, deja: deja.map((d) => ({ ...d, nom: nomEmplacement(d.emplacement) })) });
  } catch (err) { next(err); }
});

// Import « GESTION-STOCK » du jour (créé au premier « Terminer »)
async function importDuJour(connexion, utilisateurId) {
  const numero = `GESTION-STOCK-${new Date().toISOString().slice(0, 10)}`;
  const [[imp]] = await connexion.query('SELECT id FROM imports WHERE numero_livraison = ? FOR UPDATE', [numero]);
  if (imp) return imp.id;
  const [r] = await connexion.query(
    `INSERT INTO imports (numero_livraison, statut, reception, date_envoi, date_creation, date_ajout_stock, cree_par, ajoute_par)
     VALUES (?, 'ajoute', 'terminee', NOW(), NOW(), NOW(), ?, ?)`,
    [numero, utilisateurId, utilisateurId]
  );
  return r.insertId;
}

// Un produit envoyé par le téléphone, contrôlé
function lireProduit(p, i) {
  const n = i + 1;
  const famille = String(p?.famille ?? '');
  if (!FAMILLES.includes(famille)) throw refus(400, `Produit n° ${n} : famille inconnue (bobine, cosse, carton de cosses ou connecteur).`);
  const reference = normaliserReference(String(p.reference ?? '').trim()).slice(0, 50);
  if (!reference) throw refus(400, `Produit n° ${n} : référence manquante.`);
  const lot = String(p.lot ?? '').trim().slice(0, 50) || 'SANS LOT';
  const quantite = Number(p.quantite);
  if (!Number.isInteger(quantite) || quantite < 1 || quantite > MAX_QUANTITE) throw refus(400, `Produit n° ${n} (${reference}) : quantité invalide.`);
  const qr = String(p.qr ?? '').trim().slice(0, 500) || null;
  const niveau = p.niveau === null || p.niveau === undefined || p.niveau === '' ? null : Number(p.niveau);
  if (niveau !== null && ![1, 2, 3].includes(niveau)) throw refus(400, `Produit n° ${n} (${reference}) : niveau WIP 1, 2 ou 3.`);
  // carton de cosses : ses cosses par lot (le total = quantite)
  let lots = null;
  if (famille === 'carton_cosse') {
    if (quantite > MAX_COSSES_CARTON) throw refus(400, `Carton ${reference} : ${MAX_COSSES_CARTON} cosses au plus.`);
    lots = (Array.isArray(p.lots) && p.lots.length ? p.lots : [{ lot, quantite }])
      .map((x) => ({ lot: String(x?.lot ?? '').trim().slice(0, 50) || lot, quantite: Number(x?.quantite) }))
      .filter((x) => x.quantite !== 0);
    if (lots.some((x) => !Number.isInteger(x.quantite) || x.quantite < 0)) throw refus(400, `Carton ${reference} : nombre de cosses invalide.`);
    if (lots.reduce((s, x) => s + x.quantite, 0) !== quantite) throw refus(400, `Carton ${reference} : le total des cosses par lot ne fait pas ${quantite}.`);
  }
  return { famille, reference, lot, quantite, qr, manuel: !!p.manuel, doublon: !!p.doublon, niveau, lots };
}

// Palette déjà au stock sur cet emplacement (cartons de cosses ou connecteurs) : les nouveaux produits s'y ajoutent
async function paletteIci(connexion, code, famille) {
  const [[p]] = await connexion.query(
    `SELECT pc.id, pc.numero, pc.import_id FROM placements pl JOIN palettes_cosses pc ON pc.id = pl.palette_cosses_id
     WHERE pl.emplacement = ? AND pl.quantite > 0 AND COALESCE(pc.famille, 'cosse') = ? ORDER BY pc.id LIMIT 1`,
    [code, famille === 'connecteur' ? 'connecteur' : 'cosse']
  );
  return p ?? null;
}

// Lignes « à ranger » pour rangement.js (une par produit de la liste)
function lignesDuControle(produits, catalogue, palettes, wip) {
  return produits.map((p, i) => {
    const connu = catalogue.get(p.reference);
    const type = p.famille === 'carton_cosse' ? 'cosse' : p.famille;
    return {
      id: i + 1, reference: p.reference, lot: p.lot, type, quantite: p.quantite, famille: p.famille,
      taille_bobine: type === 'bobine' ? (connu?.type === 'bobine' ? connu.taille_bobine : 'petite') : null,
      type_cosse: type === 'cosse' ? (connu?.type === 'cosse' ? connu.type_cosse : 'plat') : null,
      palette_cosses_id: p.famille in NOUVELLE_PALETTE ? palettes[p.famille]?.id ?? NOUVELLE_PALETTE[p.famille] : null,
      bobine_wip: type === 'bobine' && wip,
    };
  });
}

// Le même carton (même étiquette) deux fois dans la liste : message ; sinon null
function cartonEnDouble(produits) {
  const vus = new Set();
  for (const p of produits) {
    const e = p.famille === 'carton_cosse' && p.qr && !p.manuel ? C.lireEtiquetteCarton(p.qr) : null;
    if (!e) continue;
    if (vus.has(e.date)) return `Le carton ${p.reference} est deux fois dans la liste : retirez le double`;
    vus.add(e.date);
  }
  return null;
}

const PLURIEL_TAILLE = { petite: 'petites bobines', moyenne: 'bobines moyennes', grande: 'grandes bobines' };
const NOM_FAMILLE = { bobine: 'bobine', cosse: 'cosse séparée', carton_cosse: 'carton de cosses', connecteur: 'connecteur' };

// Produits scannés, emplacement pas encore connu : peuvent-ils aller ensemble sur un même emplacement vide ?
// Mêmes règles que rangement.js (peutPartager, capacite) ; message de refus ou null.
async function controlerListe(connexion, produits) {
  const double = cartonEnDouble(produits);
  if (double) return double;
  const lignes = lignesDuControle(produits, await typesDuCatalogue(connexion, produits.map((p) => p.reference)), {}, false);
  const poses = [];
  for (const l of lignes) {
    const autre = poses.find((o) => !R.peutPartager(o, l));
    if (autre) {
      if (autre.type === 'bobine' && l.type === 'bobine') {
        return `Bobines de tailles différentes : ${autre.reference} (${PLURIEL_TAILLE[autre.taille_bobine]}) et ${l.reference} (${PLURIEL_TAILLE[l.taille_bobine]}) ; une palette n'a qu'une seule taille`;
      }
      return `${autre.reference} (${NOM_FAMILLE[autre.famille]}) et ${l.reference} (${NOM_FAMILLE[l.famille]}) ne vont pas sur le même emplacement : terminez d'abord cet emplacement`;
    }
    if (l.type === 'cosse' && !l.palette_cosses_id) {
      // cosses séparées : 10 plates ; axiales 12 seules, 6 avec 1 à 5 plates, 3 avec 6 à 10 plates
      const { plates, axiales } = R.compterCosses([...poses, l]);
      if (plates > R.COSSES_PAR_PALETTE) return `${plates} cosses plates : une palette en contient au maximum ${R.COSSES_PAR_PALETTE}`;
      if (!R.cossesAcceptees(plates, axiales)) return `${axiales} cosses axiales${plates ? ` avec ${plates} plate${plates > 1 ? 's' : ''}` : ''} : ${R.texteMaxAxiales(plates)}`;
    } else {
      const n = poses.reduce((t, o) => t + o.quantite, 0) + l.quantite;
      const max = R.capacite(l);
      if (n > max && l.type === 'bobine') return `${n} ${PLURIEL_TAILLE[l.taille_bobine]} : une palette en contient au maximum ${max}`;
    }
    poses.push(l);
  }
  return null;
}

// Règles du magasin pour ces produits posés en `code` (avec ce qui y est déjà) : message de refus ou null.
// Renvoie aussi le catalogue et les palettes trouvées (pour l'enregistrement).
async function controler(connexion, code, produits) {
  const catalogue = await typesDuCatalogue(connexion, produits.map((p) => p.reference));
  const wip = estPlaceWip(code);
  const palettes = { carton_cosse: await paletteIci(connexion, code, 'carton_cosse'), connecteur: await paletteIci(connexion, code, 'connecteur') };
  const double = cartonEnDouble(produits);
  if (double) return { refus: double, catalogue, palettes };
  for (const p of produits) {
    if (p.famille === 'bobine' && wip && !p.niveau) {
      return { refus: `${p.reference} : ${nomEmplacement(code)} est une place WIP P1, choisissez le niveau de la bobine (1, 2 ou 3)`, catalogue, palettes };
    }
    const e = p.famille === 'carton_cosse' && p.qr && !p.manuel ? C.lireEtiquetteCarton(p.qr) : null;
    if (e) {
      const [[k]] = await connexion.query(`${C.SELECT_CARTON} WHERE c.date_etiquette = ?`, [e.date]);
      const ou = k ? await emplacementDuCarton(connexion, k) : null;
      if (ou) return { refus: `Le carton n° ${k.numero} (${p.reference}) est déjà au stock en ${nomEmplacement(ou)} : retirez-le de la liste`, catalogue, palettes };
    }
  }
  const erreur = await G.refusDestination(connexion, lignesDuControle(produits, catalogue, palettes, wip), code, new Map());
  return { refus: erreur, catalogue, palettes };
}

// POST /verifier { code?, produits } : les règles, sans rien enregistrer. Sans code (à chaque produit scanné sur le
// téléphone, l'emplacement n'est pas encore connu) : la liste seule ; avec code : tout, pour cet emplacement.
router.post('/verifier', async (req, res, next) => {
  try {
    const brut = Array.isArray(req.body?.produits) ? req.body.produits : [];
    if (brut.length > MAX_PRODUITS) throw refus(400, `${MAX_PRODUITS} produits au maximum par emplacement`);
    const produits = brut.map(lireProduit);
    const vide = req.body?.code === undefined || req.body?.code === null || req.body?.code === '';
    const message = vide ? await controlerListe(db, produits) : (await controler(db, await codeValide(db, req.body.code), produits)).refus;
    if (message) return res.status(409).json({ message: `${message.replace(/\.$/, '')}.` });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// Ligne d'import du jour pour ce produit (créée au besoin) ; sa quantité augmente de `quantite`, posée en `code`
async function poserSurLigne(connexion, req, importId, catalogue, { reference, lot, type }, quantite, code, paletteId = null, cartonId = null) {
  const connu = catalogue.get(reference);
  const taille = type === 'bobine' ? (connu?.type === 'bobine' ? connu.taille_bobine : 'petite') : null;
  const typeCosse = type === 'cosse' ? (connu?.type === 'cosse' ? connu.type_cosse : 'plat') : null;
  let [[ligne]] = await connexion.query(
    'SELECT id, reference, lot, type, taille_bobine, type_cosse FROM receptions WHERE import_id = ? AND reference = ? AND lot = ? AND type = ? FOR UPDATE',
    [importId, reference, lot, type]
  );
  if (!ligne) {
    const [r] = await connexion.query(
      `INSERT INTO receptions (import_id, type, taille_bobine, type_cosse, reference, lot, date_reception, quantite, commentaire, utilisateur_id)
       VALUES (?, ?, ?, ?, ?, ?, NOW(), 0, 'Gestion de stock', ?)`,
      [importId, type, taille, typeCosse, reference, lot, req.utilisateur.id]
    );
    ligne = { id: r.insertId, reference, lot, type, taille_bobine: taille, type_cosse: typeCosse };
  }
  await connexion.query('UPDATE receptions SET quantite = quantite + ? WHERE id = ?', [quantite, ligne.id]);
  if (paletteId) {
    await connexion.query(
      `INSERT INTO placements (reception_id, emplacement, quantite, carton_id, palette_cosses_id) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE carton_id = IF(carton_id <=> VALUES(carton_id), carton_id, NULL), quantite = quantite + VALUES(quantite),
                               palette_cosses_id = COALESCE(palette_cosses_id, VALUES(palette_cosses_id))`,
      [ligne.id, code, quantite, cartonId, paletteId]
    );
  } else {
    await poserQuantite(connexion, ligne.id, code, quantite);
  }
  return ligne;
}

// Identifiant d'une cosse (ou d'un connecteur) dont le ticket n'est pas lu : « REF|lot|1000000+n », n suivant pour ce lot
async function ticketsSansEtiquette(connexion, reference, lot, n) {
  const prefixe = `${reference}|${lot}|`;
  const [[{ dernier }]] = await connexion.query(
    `SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(ticket, '|', -1) AS UNSIGNED)), 0) AS dernier FROM controles_mobile
     WHERE controle = 'reception' AND LEFT(ticket, CHAR_LENGTH(?)) = ?`,
    [prefixe, prefixe]
  );
  const depart = Math.max(Number(dernier), D.BASE_SANS_TICKET);
  return Array.from({ length: n }, (_, i) => `${prefixe}${depart + i + 1}`);
}

// Scans de réception et de rangement d'une cosse ou d'un connecteur posé sur une palette (comme s'il avait été reçu
// puis rangé avec la palette) : « Ranger le magasin », l'export et les descentes s'en servent
async function enregistrerColis(connexion, req, importId, code, ligne, tickets, { cartonId = null, paletteId, pieces = null, message }) {
  for (const ticket of tickets) {
    for (const [controle, resultat, place] of [['reception', 'conforme', null], ['rangement', 'bon_emplacement', code]]) {
      await connexion.query(
        `INSERT INTO controles_mobile (uuid, controle, resultat, reference, lot, ticket, pieces, reception_id, import_id, carton_id, palette_cosses_id, emplacement_scanne, message, reponse, utilisateur_id)
         VALUES (UUID(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)`,
        [controle, resultat, ligne.reference, ligne.lot, ticket, pieces, ligne.id, importId, cartonId, paletteId, place, message, req.utilisateur.id]
      );
    }
  }
}

// Carton de cosses : un vrai carton sur la palette de l'emplacement (créée au premier carton)
async function poserCarton(connexion, req, importId, catalogue, code, p, palette) {
  const e = p.qr && !p.manuel ? C.lireEtiquetteCarton(p.qr) : null;
  const lotCarton = (p.lots.length > 1 ? p.lots.map((x) => x.lot).join('/') : p.lots[0].lot).slice(0, 60);
  let [[k]] = e ? await connexion.query('SELECT id, numero FROM cartons WHERE date_etiquette = ? FOR UPDATE', [e.date]) : [[null]];
  if (k) {
    // carton déjà connu de l'application, mais plus au stock (stock vidé) : il revient ; ses anciennes cosses ne comptent plus
    await connexion.query("UPDATE controles_mobile SET carton_id = NULL, palette_cosses_id = NULL WHERE carton_id = ? AND controle IN ('reception', 'rangement')", [k.id]);
    await connexion.query(
      "UPDATE cartons SET palette_id = ?, reference = ?, lot = ?, statut = 'range', emplacement = ?, date_termine = COALESCE(date_termine, NOW()), date_rangement = NOW() WHERE id = ?",
      [palette.id, p.reference, lotCarton, code, k.id]
    );
  } else {
    const [[{ suivant }]] = await connexion.query("SELECT COALESCE(MAX(numero), 0) + 1 AS suivant FROM cartons WHERE import_id = ? AND contenu = 'cosse' FOR UPDATE", [importId]);
    // carton sans étiquette lue (saisi à la main) : une nouvelle date d'étiquette, pour pouvoir l'imprimer
    const date = e?.date ?? (await C.nouvelleDateEtiquette(connexion));
    const [r] = await connexion.query(
      `INSERT INTO cartons (import_id, palette_id, numero, contenu, reference, lot, statut, date_etiquette, emplacement, ouvert_par, date_termine, date_rangement)
       VALUES (?, ?, ?, 'cosse', ?, ?, 'range', ?, ?, ?, NOW(), NOW())`,
      [importId, palette.id, suivant, p.reference, lotCarton, date, code, req.utilisateur.id]
    );
    k = { id: r.insertId, numero: suivant };
  }
  const pieces = e?.pieces && Number.isInteger(e.pieces / p.quantite) ? e.pieces / p.quantite : null;
  const lignes = [];
  for (const x of p.lots) {
    const ligne = await poserSurLigne(connexion, req, importId, catalogue, { reference: p.reference, lot: x.lot, type: 'cosse' }, x.quantite, code, palette.id, k.id);
    await enregistrerColis(connexion, req, importId, code, ligne, await ticketsSansEtiquette(connexion, p.reference, x.lot, x.quantite), {
      cartonId: k.id, paletteId: palette.id, pieces, message: `Gestion de stock : cosse du carton n° ${k.numero} (ticket pas encore lu)`,
    });
    lignes.push({ ligne, quantite: x.quantite });
  }
  return lignes;
}

// Connecteur : sur la palette de connecteurs de l'emplacement (créée au premier connecteur) ; il garde son ticket
async function poserConnecteur(connexion, req, importId, catalogue, code, p, palette) {
  const ligne = await poserSurLigne(connexion, req, importId, catalogue, { reference: p.reference, lot: p.lot, type: 'connecteur' }, p.quantite, code, palette.id);
  const t = p.qr && !p.manuel ? lireTicket(p.qr) : null;
  let tickets = null;
  if (t?.cle && p.quantite === 1) {
    const [[deja]] = await connexion.query("SELECT 1 AS oui FROM controles_mobile WHERE ticket = ? AND controle = 'reception' LIMIT 1", [t.cle]);
    if (!deja) tickets = [t.cle];
  }
  tickets = tickets ?? (await ticketsSansEtiquette(connexion, p.reference, p.lot, p.quantite));
  await enregistrerColis(connexion, req, importId, code, ligne, tickets, { paletteId: palette.id, pieces: t?.confection ?? null, message: 'Gestion de stock : connecteur scanné sur place' });
  return [{ ligne, quantite: p.quantite }];
}

// POST /emplacements/:code
router.post('/emplacements/:code', async (req, res, next) => {
  const connexion = await db.getConnection();
  try {
    await verrouillerStock(connexion);
    await connexion.beginTransaction();
    const code = await codeValide(connexion, req.params.code);
    const envoi = String(req.body?.envoi ?? '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(envoi)) throw refus(400, 'Identifiant de l\'envoi manquant');
    const brut = Array.isArray(req.body?.produits) ? req.body.produits : null;
    if (!brut?.length) throw refus(400, 'Aucun produit scanné');
    if (brut.length > MAX_PRODUITS) throw refus(400, `${MAX_PRODUITS} produits au maximum par emplacement`);

    // Envoi déjà reçu (réseau coupé pendant la réponse) : rien n'est ajouté deux fois
    // (message : l'emplacement où ils sont allés, même si une autre étiquette d'emplacement est scannée ensuite)
    const [[deja]] = await connexion.query('SELECT COUNT(*) AS n, SUM(quantite) AS total, MIN(emplacement) AS emplacement FROM saisies_stock WHERE envoi = ?', [envoi]);
    if (Number(deja.n)) {
      await connexion.commit();
      const total = Number(deja.total);
      return res.json({ code: deja.emplacement, total, rejoue: true, message: `${nomEmplacement(deja.emplacement)} : ${total} produit${total > 1 ? 's' : ''} déjà ajouté${total > 1 ? 's' : ''} au stock.` });
    }

    const produits = brut.map(lireProduit);
    const { refus: message, catalogue, palettes } = await controler(connexion, code, produits);
    if (message) throw refus(409, `${message.replace(/\.$/, '')}. Rien n'est enregistré.`);
    const importId = await importDuJour(connexion, req.utilisateur.id);
    // palettes de l'emplacement : celle déjà posée, sinon une nouvelle (créée au premier produit qui en a besoin)
    const paletteDe = async (famille) => {
      if (!palettes[famille]) {
        palettes[famille] = await K.nouvellePalette(connexion, importId, code, req.utilisateur.id, famille === 'connecteur' ? 'connecteur' : 'cosse');
      }
      return palettes[famille];
    };
    const lignes = new Map(); // reception_id -> { ligne, quantite }
    for (const p of produits) {
      let posees;
      if (p.famille === 'carton_cosse') {
        posees = await poserCarton(connexion, req, importId, catalogue, code, p, await paletteDe('carton_cosse'));
      } else if (p.famille === 'connecteur') {
        posees = await poserConnecteur(connexion, req, importId, catalogue, code, p, await paletteDe('connecteur'));
      } else {
        const ligne = await poserSurLigne(connexion, req, importId, catalogue, { reference: p.reference, lot: p.lot, type: p.famille }, p.quantite, code);
        posees = [{ ligne, quantite: p.quantite }];
        const t = p.qr && !p.manuel ? lireTicket(p.qr) : null;
        // ticket d'un colis : « Ranger le magasin » retrouve ce colis à sa place (une étiquette en double : la 1re seulement)
        if (t?.cle) {
          await connexion.query(
            'INSERT IGNORE INTO inventaire_scans (ticket, qr_brut, emplacement, reception_id, quantite, utilisateur_id) VALUES (?, ?, ?, ?, 1, ?)',
            [t.cle, p.qr, code, ligne.id, req.utilisateur.id]
          );
        }
        // bobine WIP P1 : son niveau, comme au « Retour WIP P1 » (une ligne par bobine)
        if (p.famille === 'bobine' && estPlaceWip(code)) {
          for (let n = 0; n < p.quantite; n++) {
            await connexion.query(
              `INSERT INTO retours_wip (envoi, mode, ticket, qr, reference, lot, niveau, sortie_connue, emplacement, reception_id, utilisateur_id)
               VALUES (?, 'separee', ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
              [envoi, t?.cle && p.quantite === 1 ? t.cle : null, (p.qr ?? 'GESTION-STOCK (saisie à la main)').slice(0, 500), p.reference, p.lot, p.niveau, code, ligne.id, req.utilisateur.id]
            );
          }
        }
      }
      await connexion.query(
        `INSERT INTO saisies_stock (envoi, emplacement, famille, qr, reference, lot, quantite, manuel, doublon, reception_id, utilisateur_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [envoi, code, p.famille, p.qr, p.reference, p.lot, p.quantite, p.manuel, p.doublon, posees[0].ligne.id, req.utilisateur.id]
      );
      for (const { ligne, quantite } of posees) {
        const a = lignes.get(ligne.id) ?? { ligne, quantite: 0 };
        a.quantite += quantite;
        lignes.set(ligne.id, a);
      }
    }
    await enregistrerMouvements(connexion, [...lignes.values()].map((a) => ({
      origine: 'inventaire', ligne: { ...a.ligne, reception_id: a.ligne.id }, quantite: a.quantite, depuis: null, vers: code,
      commentaire: 'Gestion de stock : scanné sur place', utilisateurId: req.utilisateur.id,
    })));
    await connexion.commit();

    const total = produits.reduce((s, p) => s + p.quantite, 0);
    const parFamille = FAMILLES.map((f) => [f, produits.filter((p) => p.famille === f).length]).filter(([, n]) => n).map(([f, n]) => `${n} ${LIBELLES[f][n > 1 ? 1 : 0]}`);
    const surPalette = ['carton_cosse', 'connecteur'].filter((f) => produits.some((p) => p.famille === f)).map((f) => palettes[f]?.numero).filter(Boolean);
    res.json({
      code, total, rejoue: false,
      message: `${nomEmplacement(code)} : ${total} produit${total > 1 ? 's' : ''} ajouté${total > 1 ? 's' : ''} au stock (${parFamille.join(', ')})${surPalette.length ? ` sur la palette n° ${surPalette.join(' et ')}` : ''}.`,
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
