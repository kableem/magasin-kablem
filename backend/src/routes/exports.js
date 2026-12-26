const express = require('express');
const db = require('../db');
const { verrouillerStock, libererStock } = require('../verrou-stock');
const R = require('../rangement');
const { estPlaceWip } = require('../plan');
const { lignesEnStock } = require('./stock');
const { estGestionnaire } = require('../middleware/auth');
const { expirerPreparations, retirerReserves } = require('../reservations');
const { marquerWipProche } = require('../regles');
const { piecesDuScan, piecesParLigne, piecesDe, cumulerPieces, niveauxWip, marquerNiveauxWip } = require('../pieces');
const { ficheBobines, excelBobines } = require('../fiche-sorties');
const { pdfTicketsCorriges } = require('../etiquettes');

// Stock disponible pour une sortie : en place, moins ce que les sorties du mobile ont réservé
async function stockSortie(connexion, verrou = false) {
  await expirerPreparations(connexion);
  return marquerNiveauxWip(connexion, await marquerWipProche(connexion, await retirerReserves(connexion, await lignesEnStock(connexion, verrou))));
}

const router = express.Router();

// Lit et contrôle { reference, quantite } (query ou body)
function lireDemande(source) {
  const reference = String(source.reference || '').trim().toUpperCase();
  const quantite = Number(source.quantite);
  if (!reference) return { erreur: 'La référence est obligatoire' };
  if (!Number.isInteger(quantite) || quantite <= 0) return { erreur: 'La quantité doit être un nombre entier positif' };
  return { reference, quantite };
}

// Prélèvements FIFO pour une référence ; { erreur } si impossible
function calculerSortie(lignes, reference, quantite) {
  const stock = lignes.filter((l) => l.reference.toUpperCase() === reference);
  const disponible = stock.reduce((s, l) => s + l.quantite, 0);
  if (!stock.length) return { erreur: `La référence ${reference} n'est pas en stock` };
  if (new Set(stock.map((l) => l.type)).size > 1) {
    return { erreur: `La référence ${reference} existe sous plusieurs types : sortie impossible` };
  }
  const prelevements = R.planSortie(stock, quantite, lignes);
  if (!prelevements) {
    return { erreur: `Stock insuffisant pour ${reference} : ${disponible} disponible(s), ${quantite} demandé(s)`, disponible };
  }
  marquerLiberees(prelevements, lignes);
  return { stock, disponible, prelevements };
}

// Places qui seront vides après la sortie (tous produits confondus, toutes références)
function marquerLiberees(prelevements, lignes) {
  const restant = new Map();
  for (const l of lignes) if (l.emplacement) restant.set(l.emplacement, (restant.get(l.emplacement) ?? 0) + l.quantite);
  for (const p of prelevements) if (p.ligne.emplacement) restant.set(p.ligne.emplacement, restant.get(p.ligne.emplacement) - p.quantite);
  for (const p of prelevements) p.libere = !!p.ligne.emplacement && restant.get(p.ligne.emplacement) === 0;
}

// Sortie choisie par l'administrateur : choix = [{ ids: [placements], quantite }].
// Renvoie { prelevements, quantite, horsFifo } ou { erreur }.
function calculerChoix(lignes, reference, choix) {
  const stock = lignes.filter((l) => l.reference.toUpperCase() === reference);
  if (!stock.length) return { erreur: `La référence ${reference} n'est pas en stock` };
  if (!Array.isArray(choix) || !choix.length) return { erreur: 'Choisissez au moins un lot à sortir' };
  const prelevements = [];
  const pris = new Set();
  for (const c of choix) {
    const q = Number(c?.quantite);
    if (!Number.isInteger(q) || q <= 0) return { erreur: 'Chaque quantité choisie doit être un nombre entier positif' };
    const ids = Array.isArray(c.ids) ? c.ids.map(Number) : [];
    const sources = stock.filter((l) => ids.includes(l.id) && !pris.has(l.id));
    sources.forEach((l) => pris.add(l.id));
    const dispo = sources.reduce((s, l) => s + l.quantite, 0);
    if (q > dispo) {
      return { erreur: `Stock insuffisant pour ${reference} sur ce lot : ${dispo} disponible(s), ${q} demandé(s). Rechargez la liste.` };
    }
    let reste = q;
    for (const l of sources) {
      if (reste <= 0) break;
      const n = Math.min(reste, l.quantite);
      prelevements.push({ ligne: l, quantite: n });
      reste -= n;
    }
  }
  const quantite = prelevements.reduce((s, p) => s + p.quantite, 0);
  // Hors FIFO si ce n'est pas exactement ce que le FIFO aurait sorti
  const cle = (p) => `${p.ligne.reception_id}|${p.ligne.emplacement}`;
  const compter = (liste) => {
    const m = new Map();
    for (const p of liste) m.set(cle(p), (m.get(cle(p)) ?? 0) + p.quantite);
    return m;
  };
  const fifo = compter(R.planSortie(stock, quantite, lignes) || []);
  const choisi = compter(prelevements);
  const horsFifo = fifo.size !== choisi.size || [...choisi].some(([k, q]) => fifo.get(k) !== q);
  marquerLiberees(prelevements, lignes);
  return { prelevements, quantite, horsFifo };
}

// Prélèvements à afficher : un même lot pris au même emplacement est regroupé en une ligne.
// infos (piecesParLigne) : ajoute les pièces des colis pris (visibilité).
function versJson(prelevements, infos = null) {
  const lignes = [];
  for (const { ligne, quantite, libere } of prelevements) {
    let meme = lignes.find(
      (x) => x.lot === ligne.lot && x.date_reception === ligne.date_reception && x.emplacement === ligne.emplacement
    );
    if (meme) {
      meme.quantite += quantite;
      meme.place_liberee = meme.place_liberee || libere;
    } else {
      meme = {
        lot: ligne.lot,
        date_reception: ligne.date_reception,
        emplacement: ligne.emplacement,
        quantite,
        place_liberee: libere, // l'emplacement sera vide après la sortie
      };
      lignes.push(meme);
    }
    if (infos) cumulerPieces(meme, piecesDe(infos.get(ligne.reception_id), quantite));
  }
  return lignes;
}

// Pièces des colis pris par une sortie (visibilité)
async function piecesSortie(connexion, prelevements) {
  return piecesParLigne(connexion, prelevements.map((p) => p.ligne.reception_id));
}

// Pièces sorties (visibilité) : pieces / pieces_approx, et niveau_wip pour les bobines WIP P1.
// 1) Sortie du mobile : la somme des pièces des tickets scannés (« référence ; pièces ; … »), si chaque colis sorti a son ticket lu.
// 2) Sinon : les pièces connues des lignes de stock prises (ticket de réception, stdpack de l'import Excel).
// Inconnues : null (le web affiche « — »).
// Seules les sorties demandées sont lues (une page du détail des sorties : quelques dizaines, et non tout l'historique).
async function ajouterPiecesSorties(connexion, exports) {
  if (!exports.length) return;
  const ids = exports.map((e) => e.id);
  const [scans] = await connexion.query(
    `SELECT p.export_id, c.pieces, c.qr_brut
     FROM controles_mobile c JOIN preparations_export p ON p.id = c.preparation_id
     WHERE p.export_id IN (?) AND c.controle = 'export' AND c.resultat IN ('prelevement_ok', 'sortie_terminee')`,
    [ids]
  );
  const parTickets = new Map();
  for (const c of scans) {
    const s = parTickets.get(c.export_id) ?? { n: 0, pieces: 0, sans: 0 };
    const p = piecesDuScan(c);
    s.n++;
    if (p === null) s.sans++;
    else s.pieces += p;
    parTickets.set(c.export_id, s);
  }
  const [lignes] = await connexion.query(
    'SELECT export_id, reception_id, emplacement, CAST(SUM(quantite) AS SIGNED) AS quantite FROM export_details WHERE export_id IN (?) GROUP BY export_id, reception_id, emplacement ORDER BY MIN(id)',
    [ids]
  );
  const infos = await piecesParLigne(connexion, lignes.map((l) => l.reception_id));
  const niveaux = await niveauxWip(connexion, lignes.map((l) => l.reception_id));
  // bobines WIP notées sorties avec leur sortie (migration 058) : leur niveau exact
  const [sorties] = await connexion.query('SELECT export_id, niveau FROM retours_wip WHERE export_id IN (?) AND niveau IS NOT NULL ORDER BY niveau', [ids]);
  // sorties d'avant la migration 058 : le plus petit niveau connu de la ligne (la plus entamée part d'abord)
  const receptionIds = [...new Set(lignes.map((l) => l.reception_id).filter((id) => id !== null))];
  const [tousNiveaux] = await connexion.query(
    `SELECT reception_id, MIN(niveau) AS niveau FROM retours_wip
     WHERE niveau IS NOT NULL AND (reception_id IS NULL${receptionIds.length ? ' OR reception_id IN (?)' : ''}) GROUP BY reception_id`,
    receptionIds.length ? [receptionIds] : []
  );
  const niveauLigne = new Map(tousNiveaux.map((x) => [x.reception_id, String(x.niveau)]));
  // lignes et niveaux de chaque sortie, regroupés une fois (et non recherchés dans toute la liste pour chaque sortie)
  const lignesDe = grouper(lignes, (l) => l.export_id);
  const niveauxDe = grouper(sorties, (x) => x.export_id);
  for (const e of exports) {
    const s = parTickets.get(e.id);
    const siennes = lignesDe.get(e.id) ?? [];
    const exacts = (niveauxDe.get(e.id) ?? []).map((x) => String(x.niveau));
    const enWip = siennes.filter((l) => l.emplacement && estPlaceWip(l.emplacement));
    const niv = [...new Set(exacts.length ? exacts : enWip.map((l) => niveaux.get(l.reception_id) ?? niveauLigne.get(l.reception_id)).filter(Boolean))];
    e.wip = enWip.length > 0 || exacts.length > 0;
    e.niveau_wip = e.wip && niv.length ? niv.join(' et ') : null;
    if (e.wip) {
      // bobine WIP P1 entamée : son niveau seulement (le ticket donne les pièces de la bobine neuve)
      e.pieces = null;
      e.pieces_approx = false;
      continue;
    }
    if (s &&Number(s.n) === Number(e.quantite) && !Number(s.sans) && Number(s.pieces) > 0) {
      e.pieces = Number(s.pieces);
      e.pieces_approx = false;
      continue;
    }
    const total = {};
    for (const l of siennes) cumulerPieces(total, piecesDe(infos.get(l.reception_id), Number(l.quantite)));
    e.pieces = siennes.length ? total.pieces ?? null : null;
    e.pieces_approx = e.pieces !== null && !!total.pieces_approx;
  }
}

// Regroupe une liste par clé, en gardant l'ordre de la liste
function grouper(liste, cle) {
  const groupes = new Map();
  for (const x of liste) {
    const k = cle(x);
    const g = groupes.get(k);
    if (g) g.push(x);
    else groupes.set(k, [x]);
  }
  return groupes;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
// Filtres du détail des sorties (page Export du web), les mêmes qu'avant sur la page : référence et lot = partie du texte
// (majuscules et minuscules confondues), type de produit, période de la date de sortie (du, au : AAAA-MM-JJ)
function filtresSorties(q) {
  const conditions = [];
  const valeurs = [];
  const reference = String(q.reference ?? '').trim().toLowerCase();
  if (reference) {
    conditions.push('LOCATE(?, LOWER(e.reference COLLATE utf8mb4_bin)) > 0');
    valeurs.push(reference);
  }
  const lot = String(q.lot ?? '').trim().toLowerCase();
  if (lot) {
    conditions.push('EXISTS (SELECT 1 FROM export_details d WHERE d.export_id = e.id AND LOCATE(?, LOWER(d.lot COLLATE utf8mb4_bin)) > 0)');
    valeurs.push(lot);
  }
  if (q.type) {
    conditions.push('e.type = ?');
    valeurs.push(String(q.type));
  }
  if (DATE.test(q.du ?? '')) {
    conditions.push('e.date_export >= ?');
    valeurs.push(q.du);
  }
  if (DATE.test(q.au ?? '')) {
    conditions.push('e.date_export < DATE_ADD(?, INTERVAL 1 DAY)');
    valeurs.push(q.au);
  }
  return { ou: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', valeurs };
}
// Page demandée : 100 sorties par défaut, 500 au plus
const lirePage = (q) => ({
  page: Math.max(Number.parseInt(q.page, 10) || 1, 1),
  taille: Math.min(Math.max(Number.parseInt(q.taille, 10) || 100, 1), 500),
});

// GET /api/exports  -> historique des sorties, avec le détail (lot, emplacement)
// GET /api/exports?page=1&taille=100&reference=&lot=&type=&du=&au=  -> une page des sorties filtrées :
//     { lignes, total, page, taille, total_produits, total_sachets } (totaux de toutes les sorties filtrées)
router.get('/', async (req, res, next) => {
  try {
    const page = req.query.page === undefined ? null : lirePage(req.query);
    const { ou, valeurs } = page ? filtresSorties(req.query) : { ou: '', valeurs: [] };
    const [exports] = await db.query(
      `SELECT e.id, DATE_FORMAT(e.date_export, '%Y-%m-%dT%H:%i:%s') AS date_export, e.reference, e.type,
              e.taille_bobine, e.quantite, e.unite, e.destination, e.origine, e.motif_force, e.hors_fifo = 1 AS hors_fifo,
              u.matricule AS utilisateur,
              su.colis AS urgence_colis, su.import_id AS urgence_import_id, iu.numero_livraison AS urgence_livraison, au.matricule AS urgence_autorise_par
       FROM exports e LEFT JOIN utilisateurs u ON u.id = e.utilisateur_id
       LEFT JOIN sorties_urgentes su ON su.export_id = e.id
       LEFT JOIN imports iu ON iu.id = su.import_id
       LEFT JOIN utilisateurs au ON au.id = su.autorise_par
       ${ou}
       ORDER BY e.date_export DESC, e.id DESC${page ? ' LIMIT ? OFFSET ?' : ''}`,
      page ? [...valeurs, page.taille, (page.page - 1) * page.taille] : []
    );
    // Sortie urgente : colis sorti pendant la réception de son import
    for (const e of exports) {
      const { urgence_colis, urgence_import_id, urgence_livraison, urgence_autorise_par } = e;
      delete e.urgence_colis;
      delete e.urgence_import_id;
      delete e.urgence_livraison;
      delete e.urgence_autorise_par;
      e.urgence = urgence_colis === null || urgence_colis === undefined
        ? null
        : { colis: urgence_colis, import_id: urgence_import_id, numero_livraison: urgence_livraison, autorise_par: urgence_autorise_par };
    }
    // détail (lot, emplacement) des sorties renvoyées seulement (une page : quelques dizaines de sorties)
    const ids = exports.map((e) => e.id);
    const [details] = page && !ids.length ? [[]] : await db.query(
      `SELECT export_id, lot, DATE_FORMAT(date_reception, '%Y-%m-%dT%H:%i:%s') AS date_reception, emplacement,
              CAST(SUM(quantite) AS SIGNED) AS quantite
       FROM export_details
       ${page ? 'WHERE export_id IN (?)' : ''}
       GROUP BY export_id, lot, date_reception, emplacement
       ORDER BY MIN(id)`,
      page ? [ids] : []
    );
    const detailsDe = grouper(details, (d) => d.export_id);
    for (const e of exports) e.details = detailsDe.get(e.id) ?? [];
    await ajouterPiecesSorties(db, exports);
    if (!page) return res.json(exports);
    // totaux de toutes les sorties filtrées (pas seulement de la page) : produits sortis, et sachets de connecteurs à part
    const [[t]] = await db.query(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN e.unite = 'sachet' THEN 0 ELSE e.quantite END), 0) AS produits,
              COALESCE(SUM(CASE WHEN e.unite = 'sachet' THEN e.quantite ELSE 0 END), 0) AS sachets
       FROM exports e ${ou}`,
      valeurs
    );
    res.json({ lignes: exports, total: Number(t.total), page: page.page, taille: page.taille, total_produits: Number(t.produits), total_sachets: Number(t.sachets) });
  } catch (err) { next(err); }
});

// Connecteurs servis par sachet (migration 062) : cartons entamés encore au stock et leur nouveau ticket à imprimer
// (même format ACCETTATO que la correction des tickets : même référence, même lot, même suffixe, même n° de colis,
// quantité = pièces restantes). a_imprimer : la quantité a changé depuis le dernier ticket imprimé.
// Cartons entamés importés de l'ancienne base (migration 064, importe) : nouveau n° de colis, donc toujours à imprimer
// tant qu'ils ne l'ont jamais été ; montrés tant que leur ligne de stock existe. Cartons aux sachets comptés sur le mobile
// (migration 065, compte) : à imprimer tant que leur ticket n'a pas été imprimé depuis le comptage (un comptage remet
// pieces_imprimees à NULL).
// Page « Tickets connecteurs » du web (badge rouge du menu : GET /cartons-entames/nombre).
const CE_A_IMPRIMER = `(ce.pieces <> COALESCE(ce.pieces_imprimees, IF(ce.import_id IS NULL AND ce.compte_le IS NULL, ce.pieces_initiales, -1)))`;
const CE_AU_STOCK = `ce.statut = 'en_stock' AND ce.pieces > 0
         AND (ce.pieces < ce.pieces_initiales OR ce.pieces_imprimees IS NOT NULL OR ce.import_id IS NOT NULL OR ce.compte_le IS NOT NULL)
         AND ((ce.import_id IS NULL AND ce.compte_le IS NULL) OR EXISTS (SELECT 1 FROM placements p WHERE p.reception_id = ce.reception_id AND p.quantite > 0))`;

router.get('/cartons-entames', async (req, res, next) => {
  try {
    const [l] = await db.query(
      `SELECT ce.id, ce.reference, ce.lot, ce.suffixe, ce.colis, ce.emplacement, ce.pieces_initiales, ce.pieces, ce.pieces_imprimees,
              ce.qr, ce.nb_impressions, DATE_FORMAT(ce.imprime_le, '%Y-%m-%dT%H:%i:%s') AS imprime_le,
              DATE_FORMAT(ce.date_maj, '%Y-%m-%dT%H:%i:%s') AS date_maj, ce.import_id IS NOT NULL AS importe,
              DATE_FORMAT(ce.compte_le, '%Y-%m-%dT%H:%i:%s') AS compte_le,
              ${CE_A_IMPRIMER} AS a_imprimer,
              (SELECT COUNT(*) FROM sachets_sortis s WHERE s.carton_entame_id = ce.id) AS sachets,
              (SELECT COUNT(*) FROM sachets_comptes s WHERE s.carton_entame_id = ce.id) AS sachets_comptes
       FROM cartons_entames ce
       WHERE ${CE_AU_STOCK}
       ORDER BY a_imprimer DESC, ce.date_maj DESC, ce.id DESC`
    );
    res.json(l.map((c) => ({ ...c, a_imprimer: !!c.a_imprimer, importe: !!c.importe, sachets: Number(c.sachets), sachets_comptes: Number(c.sachets_comptes) })));
  } catch (err) { next(err); }
});

// GET /api/exports/cartons-entames/nombre : tickets de cartons de connecteurs pas encore imprimés (badge rouge du menu
// « Tickets connecteurs », demandé toutes les 30 secondes par le web)
router.get('/cartons-entames/nombre', async (req, res, next) => {
  try {
    const [[r]] = await db.query(`SELECT COUNT(*) AS n FROM cartons_entames ce WHERE ${CE_AU_STOCK} AND ${CE_A_IMPRIMER}`);
    res.json({ a_imprimer: Number(r.n) });
  } catch (err) { next(err); }
});

// GET /api/exports/cartons-entames/tickets?ids=1,2 : PDF des nouveaux tickets (une page 115 × 75 mm par carton) ;
// les cartons sont notés imprimés à leur quantité du moment
router.get('/cartons-entames/tickets', async (req, res, next) => {
  try {
    const ids = [...new Set(String(req.query.ids ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) return res.status(400).json({ message: 'Aucun ticket choisi.' });
    if (ids.length > 300) return res.status(400).json({ message: '300 tickets au plus par impression.' });
    const [l] = await db.query(
      `SELECT id, reference, lot, suffixe, colis, pieces, qr, DATE_FORMAT(date_maj, '%d/%m/%Y') AS date FROM cartons_entames
       WHERE id IN (?) AND statut = 'en_stock' AND pieces > 0 ORDER BY reference, lot, colis`,
      [ids]
    );
    if (!l.length) return res.status(404).json({ message: 'Rien à imprimer : ces cartons sont vides ou ne sont plus au stock.' });
    for (const c of l) {
      await db.query('UPDATE cartons_entames SET pieces_imprimees = ?, nb_impressions = nb_impressions + 1, imprime_le = NOW() WHERE id = ?', [c.pieces, c.id]);
    }
    const nom = l.length === 1 ? `ticket-carton-${l[0].reference}-${l[0].lot}-${l[0].colis}`.replace(/[^\w-]+/g, '-') : 'tickets-cartons-entames';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${nom}.pdf"`);
    await pdfTicketsCorriges(l.map((c) => ({ reference: c.reference, quantite: c.pieces, lot: c.lot, suffixe: c.suffixe, qr: c.qr, numero_suivi: null, date: c.date })), res);
  } catch (err) { next(err); }
});

// GET /api/exports/bobines?du=AAAA-MM-JJ&au=AAAA-MM-JJ[&famille=cosse] : fichier des sorties de bobines (une ligne par
// bobine), ou de cosses (famille=cosse : une ligne par colis, QTE du ticket, STOCKAGE « MP »)
router.get('/bobines', async (req, res, next) => {
  try {
    res.json(await ficheBobines(db, req.query));
  } catch (err) { next(err); }
});

// GET /api/exports/bobines/excel : le même fichier, en Excel (mise en page du fichier du magasin)
router.get('/bobines/excel', async (req, res, next) => {
  try {
    const fiche = await ficheBobines(db, req.query);
    const classeur = await excelBobines(fiche);
    const quoi = fiche.famille === 'cosse' ? 'cosses' : 'bobines';
    const nom = fiche.du === fiche.au ? `sorties-${quoi}-${fiche.du}.xlsx` : `sorties-${quoi}-${fiche.du}-au-${fiche.au}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${nom}"`);
    await classeur.xlsx.write(res);
    res.end();
  } catch (err) { next(err); }
});

// GET /api/exports/apercu?reference=F0411&quantite=3
// Ce que le FIFO fera sortir (lot, date, emplacement), sans rien modifier.
router.get('/apercu', async (req, res, next) => {
  try {
    const demande = lireDemande(req.query);
    if (demande.erreur) return res.status(400).json({ message: demande.erreur });
    const sortie = calculerSortie(await stockSortie(db), demande.reference, demande.quantite);
    if (sortie.erreur) return res.status(409).json({ message: sortie.erreur, disponible: sortie.disponible ?? 0 });
    const prelevements = versJson(sortie.prelevements, await piecesSortie(db, sortie.prelevements));
    const total = {};
    for (const p of prelevements) cumulerPieces(total, p.pieces === null ? null : { pieces: p.pieces, approx: p.pieces_approx });
    res.json({
      reference: demande.reference,
      quantite: demande.quantite,
      disponible: sortie.disponible,
      pieces: total.pieces ?? null, // pièces des colis qui sortiront
      pieces_approx: total.pieces_approx ?? false,
      prelevements,
    });
  } catch (err) { next(err); }
});

// GET /api/exports/disponible?reference=F0411  (administrateur : sortie sans FIFO)
// Tous les lots disponibles de la référence, dans l'ordre du FIFO ; ids = placements regroupés
router.get('/disponible', async (req, res, next) => {
  try {
    if (req.utilisateur.role !== 'admin') return res.status(403).json({ message: "Réservé à l'administrateur" });
    const reference = String(req.query.reference || '').trim().toUpperCase();
    if (!reference) return res.status(400).json({ message: 'La référence est obligatoire' });
    const lignes = await stockSortie(db);
    const stock = lignes.filter((l) => l.reference.toUpperCase() === reference);
    const total = stock.reduce((s, l) => s + l.quantite, 0);
    const groupes = [];
    const infos = await piecesParLigne(db, stock.map((l) => l.reception_id));
    for (const { ligne: l } of R.planSortie(stock, total, lignes) || []) {
      let meme = groupes.find((g) => g.lot === l.lot && g.date_reception === l.date_reception && g.emplacement === l.emplacement);
      if (meme) {
        meme.ids.push(l.id);
        meme.quantite += l.quantite;
      } else {
        meme = { ids: [l.id], lot: l.lot, date_reception: l.date_reception, emplacement: l.emplacement, quantite: l.quantite };
        groupes.push(meme);
      }
      cumulerPieces(meme, piecesDe(infos.get(l.reception_id), l.quantite)); // pièces de ces colis (visibilité)
    }
    res.json({ reference, disponible: total, lignes: groupes });
  } catch (err) { next(err); }
});

// Destinations possibles (obligatoire)
const DESTINATIONS = ['P1', 'P2', 'P3', 'CET', 'MCW'];

// Écrit la sortie (dans la transaction en cours) : export + détail, produits retirés du stock.
// prelevements : [{ ligne (placement en stock), quantite }]. Renvoie l'identifiant de l'export.
// origine : 'mobile' (sortie contrôlée au scan) ou 'web_secours' (motif obligatoire)
// horsFifo : l'administrateur a pris au moins un produit à la place de celui proposé par le FIFO
async function enregistrerSortie(connexion, prelevements, { quantite, destination, utilisateurId, origine = 'web', motifForce = null, horsFifo = false }) {
  const premiere = prelevements[0].ligne;
  const [resultat] = await connexion.query(
    `INSERT INTO exports (reference, type, taille_bobine, quantite, destination, origine, motif_force, hors_fifo, utilisateur_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [premiere.reference, premiere.type, premiere.taille_bobine, quantite, destination, origine, motifForce, horsFifo ? 1 : 0, utilisateurId]
  );
  for (const { ligne, quantite: q } of prelevements) {
    await connexion.query(
      `INSERT INTO export_details (export_id, reception_id, lot, date_reception, emplacement, quantite)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [resultat.insertId, ligne.reception_id, ligne.lot, ligne.date_reception.replace('T', ' '), ligne.emplacement, q]
    );
    // bobines WIP : les plus entamées sortent (niveau 1, puis 2, puis 3) ; notées sorties (migration 058)
    if (ligne.type === 'bobine') {
      await connexion.query(
        `UPDATE retours_wip SET date_sortie = NOW(), export_id = ? WHERE reception_id = ? AND date_sortie IS NULL
         ORDER BY emplacement <=> ? DESC, niveau IS NULL, niveau, id LIMIT ?`,
        [resultat.insertId, ligne.reception_id, ligne.emplacement, q]
      );
    }
    if (q === ligne.quantite) {
      await connexion.query('DELETE FROM placements WHERE id = ?', [ligne.id]);
    } else {
      await connexion.query('UPDATE placements SET quantite = quantite - ? WHERE id = ?', [q, ligne.id]);
    }
  }
  return resultat.insertId;
}

// POST /api/exports  { reference, quantite, destination, force: true, motif_force }
// Les sorties se font sur le mobile (FIFO contrôlé au scan : bon produit, bon emplacement).
// Depuis le web, c'est un secours réservé à l'administrateur et au chef, avec un motif obligatoire.
// FIFO imposé par le serveur ; les produits réservés par une sortie en cours sur le mobile sont exclus.
router.post('/', async (req, res, next) => {
  if (!estGestionnaire(req.utilisateur) || req.body?.force !== true) {
    return res.status(409).json({
      code: 'sortie_mobile_requise',
      message: "Les sorties vers la production se font sur l'application mobile (Export) : le FIFO est contrôlé au scan. Depuis le web, seul le chef peut faire une sortie de secours, avec un motif.",
    });
  }
  // Sortie choisie (sans FIFO) : administrateur seulement
  const avecChoix = req.body.choix !== undefined;
  if (avecChoix && req.utilisateur.role !== 'admin') {
    return res.status(403).json({ message: "Seul l'administrateur peut choisir les lots à sortir (sans FIFO)" });
  }
  // Motif obligatoire pour le chef ; facultatif pour l'administrateur
  const saisi = String(req.body.motif_force ?? '').trim();
  const motifForce = saisi || (req.utilisateur.role === 'admin' ? "Sortie par l'administrateur" : '');
  if (motifForce.length < 3) return res.status(400).json({ message: 'Indiquez le motif de la sortie sans contrôle mobile (ex. téléphone en panne)' });
  if (motifForce.length > 255) return res.status(400).json({ message: 'Le motif ne doit pas dépasser 255 caractères' });
  const demande = avecChoix
    ? { reference: String(req.body.reference || '').trim().toUpperCase() }
    : lireDemande(req.body || {});
  if (!demande.reference && !demande.erreur) return res.status(400).json({ message: 'La référence est obligatoire' });
  if (demande.erreur) return res.status(400).json({ message: demande.erreur });
  const destination = String(req.body.destination || '').trim().toUpperCase();
  if (!DESTINATIONS.includes(destination)) {
    return res.status(400).json({ message: 'La destination est obligatoire : P1, P2, P3, CET ou MCW' });
  }

  const connexion = await db.getConnection();
  try {
    await verrouillerStock(connexion); // une opération sur le stock à la fois
    await connexion.beginTransaction();
    const lignes = await stockSortie(connexion, true);
    const sortie = avecChoix
      ? calculerChoix(lignes, demande.reference, req.body.choix)
      : { ...calculerSortie(lignes, demande.reference, demande.quantite), quantite: demande.quantite, horsFifo: false };
    if (sortie.erreur) {
      await connexion.rollback();
      return res.status(409).json({ message: sortie.erreur, disponible: sortie.disponible ?? 0 });
    }

    const premiere = sortie.prelevements[0].ligne;
    const exportId = await enregistrerSortie(connexion, sortie.prelevements, {
      quantite: sortie.quantite, destination, utilisateurId: req.utilisateur.id, origine: 'web_secours', motifForce,
      horsFifo: sortie.horsFifo,
    });

    await connexion.commit();
    res.status(201).json({
      id: exportId,
      reference: premiere.reference,
      quantite: sortie.quantite,
      hors_fifo: sortie.horsFifo,
      placesLiberees: [...new Set(sortie.prelevements.filter((p) => p.libere).map((p) => p.ligne.emplacement))],
      prelevements: versJson(sortie.prelevements),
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
module.exports.calculerSortie = calculerSortie;
module.exports.calculerChoix = calculerChoix;
module.exports.enregistrerSortie = enregistrerSortie;
module.exports.lireDemande = lireDemande;
module.exports.DESTINATIONS = DESTINATIONS;
