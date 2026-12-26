// Connecteurs servis par sachet (migration 062) : un carton de connecteurs ouvert pour en sortir des sachets reste au
// stock avec ses pièces restantes. Son nouveau ticket (même lot, même suffixe, même n° de colis, nouvelle quantité) est
// imprimé depuis la page « Tickets connecteurs » du web ; l'ancien et le nouveau ticket ont la même clé : les deux désignent ce carton.
// Le carton vide quitte le stock à la fin de la sortie.
// Cartons déjà entamés dans l'ancienne application (migration 064) : créés à l'import du stock (fichier Excel) avec les
// pièces restantes du fichier et un NOUVEAU ticket (même lot, n° de colis 9xxxxx donné par l'application, import_id).
// Carton sans ticket de l'application (migration 065) : le magasinier compte ses sachets sur le mobile, l'application
// crée son ticket (ou refait celui du carton entamé prévu) avec la somme des sachets comptés (compte_le).
const { lireTicket } = require('./ticket');

// même forme que le ticket de l'entreprise : quantité sur 5 chiffres (« K0601;04500;7;202615750;1 »)
const qrCarton = (c) => `${c.reference};${String(c.pieces).padStart(5, '0')};${c.colis};${c.lot};${c.suffixe}`;

const COLONNES = `id, ticket, reference, lot, suffixe, colis, reception_id, import_id, emplacement, pieces_initiales, pieces, pieces_imprimees,
  qr, statut, nb_impressions, imprime_le, date_ouverture, date_maj, compte_le`;

// Carton entamé encore au stock, par la clé de son ticket
async function cartonEntame(connexion, cle, verrou = false) {
  if (!cle) return null;
  const [[c]] = await connexion.query(
    `SELECT ${COLONNES} FROM cartons_entames WHERE ticket = ? AND statut = 'en_stock' ORDER BY id DESC LIMIT 1 ${verrou ? 'FOR UPDATE' : ''}`,
    [cle]
  );
  return c ?? null;
}

async function parId(connexion, id, verrou = false) {
  if (!id) return null;
  const [[c]] = await connexion.query(`SELECT ${COLONNES} FROM cartons_entames WHERE id = ? ${verrou ? 'FOR UPDATE' : ''}`, [id]);
  return c ?? null;
}

// Tous ses sachets sont sortis (le carton a été jeté)
async function cartonVide(connexion, cle) {
  const [[c]] = await connexion.query("SELECT id FROM cartons_entames WHERE ticket = ? AND statut = 'vide' LIMIT 1", [cle]);
  return !!c;
}

// Le carton est-il ouvert (ou prévu) par une autre sortie en cours ?
async function priseParUneAutreSortie(connexion, id, preparationId) {
  const [[x]] = await connexion.query(
    `SELECT p.id, p.quantite, p.reference FROM preparations_export p
     WHERE p.statut = 'en_cours' AND p.id <> ? AND (p.carton_ouvert = ? OR EXISTS (
       SELECT 1 FROM preparation_lignes l WHERE l.preparation_id = p.id AND l.carton_entame_id = ? AND l.valide = 0))
     LIMIT 1`,
    [preparationId ?? 0, id, id]
  );
  return x ?? null;
}

// Cartons entamés libres d'une référence, les plus anciens d'abord
async function cartonsLibres(connexion, reference) {
  const [l] = await connexion.query(
    `SELECT ${COLONNES} FROM cartons_entames ce
     WHERE ce.statut = 'en_stock' AND ce.reference = ? AND ce.pieces > 0
       AND NOT EXISTS (SELECT 1 FROM preparations_export x WHERE x.statut = 'en_cours' AND x.carton_ouvert = ce.id)
       AND NOT EXISTS (SELECT 1 FROM preparation_lignes l JOIN preparations_export x ON x.id = l.preparation_id AND x.statut = 'en_cours'
                       WHERE l.carton_entame_id = ce.id AND l.valide = 0)
     ORDER BY ce.date_ouverture, ce.id`,
    [reference]
  );
  return l;
}

// Carton ouvert pour la première fois : ses pièces sont celles de son ticket
async function ouvrir(connexion, { ticket, receptionId, emplacement, pieces, utilisateurId }) {
  const c = { reference: ticket.reference, lot: ticket.lot, suffixe: ticket.suffixe, colis: ticket.colis, pieces };
  const [r] = await connexion.query(
    `INSERT INTO cartons_entames (ticket, reference, lot, suffixe, colis, reception_id, emplacement, pieces_initiales, pieces, qr, utilisateur_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [ticket.cle, c.reference, c.lot, c.suffixe, c.colis, receptionId, emplacement, pieces, pieces, qrCarton(c), utilisateurId]
  );
  return parId(connexion, r.insertId, true);
}

// Nouvelles pièces du carton (sachet sorti ou remis) : nouveau QR ; vide à 0
async function changerPieces(connexion, c, pieces) {
  await connexion.query(
    "UPDATE cartons_entames SET pieces = ?, qr = ?, statut = IF(? <= 0, 'vide', 'en_stock'), date_maj = NOW() WHERE id = ?",
    [pieces, qrCarton({ ...c, pieces }), pieces, c.id]
  );
}

// Sachets d'une sortie annulée ou expirée : remis dans leur carton (rien n'est sorti).
// Un carton revenu à sa quantité d'origine, jamais imprimé, redevient un carton comme les autres.
async function remettreSachets(connexion, preparationIds) {
  const ids = [...new Set(preparationIds.filter(Boolean))];
  if (!ids.length) return;
  const [parCarton] = await connexion.query(
    `SELECT carton_entame_id AS id, CAST(SUM(pieces) AS SIGNED) AS pieces FROM sachets_sortis
     WHERE preparation_id IN (?) AND export_id IS NULL GROUP BY carton_entame_id`,
    [ids]
  );
  await connexion.query('DELETE FROM sachets_sortis WHERE preparation_id IN (?) AND export_id IS NULL', [ids]);
  // comptage d'un carton commencé et pas fini (aucun ticket créé) : oublié
  await connexion.query('DELETE FROM sachets_comptes WHERE preparation_id IN (?) AND carton_entame_id IS NULL', [ids]);
  for (const s of parCarton) {
    const c = await parId(connexion, s.id);
    if (c) await changerPieces(connexion, c, Number(c.pieces) + Number(s.pieces));
  }
  // cartons seulement ouverts par ces sorties (aucun sachet sorti, jamais imprimés) : oubliés
  const [ouverts] = await connexion.query(
    `SELECT DISTINCT carton_entame_id AS id FROM preparation_lignes WHERE preparation_id IN (?) AND carton_entame_id IS NOT NULL
     UNION SELECT carton_ouvert FROM preparations_export WHERE id IN (?) AND carton_ouvert IS NOT NULL`,
    [ids, ids]
  );
  if (ouverts.length) {
    await connexion.query(
      `DELETE ce FROM cartons_entames ce
       WHERE ce.id IN (?) AND ce.pieces = ce.pieces_initiales AND ce.pieces_imprimees IS NULL AND ce.import_id IS NULL AND ce.compte_le IS NULL
         AND NOT EXISTS (SELECT 1 FROM sachets_sortis s WHERE s.carton_entame_id = ce.id)`,
      [ouverts.map((o) => o.id)]
    );
  }
  await connexion.query('UPDATE preparations_export SET carton_ouvert = NULL WHERE id IN (?)', [ids]);
}

// Cartons sortis entiers (sortie par carton) : ils ne sont plus au stock
async function cartonsSortis(connexion, cles) {
  const l = [...new Set(cles.filter(Boolean))];
  if (l.length) await connexion.query("UPDATE cartons_entames SET statut = 'sorti', date_maj = NOW() WHERE statut = 'en_stock' AND ticket IN (?)", [l]);
}

// Pièces déjà sorties en sachets des cartons entamés encore au stock, par ligne de stock (« reception_id|emplacement »)
async function piecesSortiesParLigne(connexion, receptionIds) {
  const ids = [...new Set(receptionIds.filter(Boolean))];
  const m = new Map();
  if (!ids.length) return m;
  const [l] = await connexion.query(
    `SELECT reception_id, emplacement, CAST(SUM(pieces_initiales - pieces) AS SIGNED) AS sorties FROM cartons_entames
     WHERE statut = 'en_stock' AND reception_id IN (?) GROUP BY reception_id, emplacement`,
    [ids]
  );
  for (const x of l) m.set(`${x.reception_id}|${x.emplacement ?? ''}`, Number(x.sorties));
  return m;
}

// ---------- Cartons entamés de l'ancienne base (import du stock, migration 064) ----------

// N° de colis du nouveau ticket : 900000 + (id % 100000), 6 chiffres comme un n° de colis du fournisseur
const COLIS_IMPORTE = 900000;

// Lot du fichier écrit sur le ticket : « 202514534 » (suffixe 1) ou « 202514534-2 » (suffixe 2) ; null si impossible
function lotDuTicket(lot) {
  const m = /^(\d{4,12})(?:-(\d{1,4}))?$/.exec(String(lot ?? '').trim());
  return m ? { lot: m[1], suffixe: m[2] ?? '1' } : null;
}

// Le nouveau ticket de ce carton pourra-t-il être lu au scan ? (lot de ticket, référence sans « ; » ni « | »)
function ticketPossible(reference, lot) {
  const l = lotDuTicket(lot);
  return !!l && !!lireTicket(qrCarton({ reference, ...l, colis: COLIS_IMPORTE + 1, pieces: 1 }))?.cle;
}

// Carton avec un NOUVEAU ticket de l'application (n° de colis 9xxxxx) : importé de l'ancienne base (importId), ou dont
// les sachets ont été comptés sur le mobile (compte). Au stock sur sa ligne (reception_id) : pièces du carton plein
// (piecesInitiales) et pièces restantes (pieces) ; jamais imprimé. lot : « 202514534 » ou « 202514534-2 ». Renvoie son id.
async function creerAvecTicket(connexion, { reference, lot, receptionId, importId = null, emplacement, piecesInitiales, pieces, utilisateurId, compte = false }) {
  const l = lotDuTicket(lot);
  if (!l) throw Object.assign(new Error(`Carton entamé ${reference} : le lot « ${lot} » ne peut pas aller sur un ticket.`), { status: 400 });
  const [r] = await connexion.query(
    `INSERT INTO cartons_entames (ticket, reference, lot, suffixe, colis, reception_id, import_id, emplacement, pieces_initiales, pieces, qr, utilisateur_id,
                                  compte_le, compte_par)
     VALUES ('', ?, ?, ?, 0, ?, ?, ?, ?, ?, '', ?, IF(?, NOW(), NULL), IF(?, ?, NULL))`,
    [reference, l.lot, l.suffixe, receptionId, importId, emplacement, piecesInitiales, pieces, utilisateurId, compte, compte, utilisateurId]
  );
  const c = { reference, ...l, colis: COLIS_IMPORTE + (r.insertId % 100000), pieces };
  const qr = qrCarton(c);
  const cle = lireTicket(qr)?.cle;
  if (!cle) throw Object.assign(new Error(`Carton entamé ${reference} : ticket illisible (${qr}).`), { status: 400 });
  await connexion.query('UPDATE cartons_entames SET colis = ?, qr = ?, ticket = ? WHERE id = ?', [c.colis, qr, cle, r.insertId]);
  return r.insertId;
}
const creerImporte = (connexion, champs) => creerAvecTicket(connexion, champs);

// Carton entamé sans son ticket, recompté sur le mobile : ses pièces sont celles des sachets comptés, son ticket (même
// clé) est à réimprimer
async function recompter(connexion, c, pieces, utilisateurId, emplacement) {
  await connexion.query(
    // pieces_imprimees = NULL : le carton n'a plus de ticket collé, son ticket est à imprimer
    `UPDATE cartons_entames SET pieces = ?, qr = ?, statut = 'en_stock', emplacement = COALESCE(?, emplacement), compte_le = NOW(), compte_par = ?,
       pieces_imprimees = NULL, date_maj = NOW() WHERE id = ?`,
    [pieces, qrCarton({ ...c, pieces }), emplacement, utilisateurId, c.id]
  );
}

// Comptage en cours d'une sortie (sachets scannés, ticket du carton pas encore créé)
async function comptageEnCours(connexion, preparationId) {
  const [[c]] = await connexion.query(
    `SELECT COUNT(*) AS sachets, CAST(COALESCE(SUM(pieces), 0) AS SIGNED) AS pieces, MIN(lot) AS lot
     FROM sachets_comptes WHERE preparation_id = ? AND carton_entame_id IS NULL`,
    [preparationId]
  );
  return { sachets: Number(c.sachets), pieces: Number(c.pieces), lot: c.lot ?? null };
}

module.exports = {
  lotDuTicket, ticketPossible, creerImporte, creerAvecTicket, recompter, comptageEnCours,
  qrCarton, cartonEntame, parId, cartonVide, priseParUneAutreSortie, cartonsLibres, ouvrir, changerPieces,
  remettreSachets, cartonsSortis, piecesSortiesParLigne,
};
