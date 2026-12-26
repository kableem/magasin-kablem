const { estPlaceWip } = require('./plan');

const { lireTicket } = require('./ticket');

// Pièces d'un colis d'après son ticket : ticket du fournisseur « référence ; pièces ; n° de colis ; lot ; suffixe »
// → les pièces (confection) ; ticket « référence ; quantité ; lot » → sa quantité. null si illisible.
function piecesDuTicket(t) {
  if (!t) return null;
  const n = t.colis != null || t.cle ? t.confection : t.confection ?? t.quantite;
  return Number(n) > 0 ? Number(n) : null;
}

// Pièces d'un scan enregistré (controles_mobile) : sa colonne pieces, sinon relues dans son QR (anciens scans de sortie)
const piecesDuScan = (c) => (Number(c.pieces) > 0 ? Number(c.pieces) : piecesDuTicket(lireTicket(c.qr_brut)));

// Pièces des colis en stock : pour la visibilité seulement (le stock, le FIFO et les sorties se comptent en colis).
// Les pièces d'un colis viennent de son ticket scanné à la réception. Un produit entré sans ticket lu (inventaire, ancien import) n'a pas de pièces connues.

// Pour chaque ligne d'import : colis reçus, pièces, et si tous ses colis ont la même quantité
async function piecesParLigne(connexion, receptionIds) {
  const ids = [...new Set(receptionIds.filter(Boolean))];
  const infos = new Map();
  if (!ids.length) return infos;
  const [lignes] = await connexion.query(
    `SELECT c.reception_id, COUNT(*) AS colis,
            SUM(c.pieces) AS pieces, MIN(c.pieces) AS mini, MAX(c.pieces) AS maxi, SUM(c.pieces IS NULL) AS sans
     FROM controles_mobile c
     JOIN receptions r ON r.id = c.reception_id
     WHERE c.reception_id IN (?) AND c.controle = 'reception' AND c.resultat IN ('conforme', 'ecart_quantite') AND c.ticket IS NOT NULL
     GROUP BY c.reception_id`,
    [ids]
  );
  // bobines revenues de la production (retour WIP P1, migration 053) : la quantité restante écrite par le magasinier
  // (anciens retours) ; depuis la migration 056, le niveau seulement : pièces inconnues
  const [retours] = await connexion.query(
    'SELECT reception_id, COUNT(*) AS colis, SUM(pieces) AS pieces, MIN(pieces) AS mini, MAX(pieces) AS maxi, SUM(pieces IS NULL) AS sans FROM retours_wip WHERE reception_id IN (?) GROUP BY reception_id',
    [ids]
  );
  for (const l of [...lignes, ...retours]) {
    if (Number(l.sans) > 0) continue; // un colis sans quantité lue : pièces inconnues
    infos.set(l.reception_id, { colis: Number(l.colis), pieces: Number(l.pieces), mini: Number(l.mini), maxi: Number(l.maxi) });
  }
  // stock importé du fichier Excel (migration 057) : pièces de chaque produit = stdpack du fichier
  const [importes] = await connexion.query(
    'SELECT id AS reception_id, quantite, pieces_par_colis FROM receptions WHERE id IN (?) AND pieces_par_colis IS NOT NULL',
    [ids]
  );
  for (const l of importes) {
    if (infos.has(l.reception_id)) continue;
    const ppc = Number(l.pieces_par_colis);
    const colis = Math.max(Number(l.quantite), 1);
    infos.set(l.reception_id, { colis, pieces: colis * ppc, mini: ppc, maxi: ppc });
  }
  return infos;
}

// Pièces de `quantite` colis d'une ligne : exactes si tous ses colis ont la même quantité, ou s'il s'agit de
// tous ses colis ; sinon estimées (moyenne par colis). null si inconnues.
function piecesDe(info, quantite) {
  if (!info || !info.colis) return null;
  if (info.mini === info.maxi) return { pieces: quantite * info.mini, approx: false };
  if (quantite === info.colis) return { pieces: info.pieces, approx: false };
  return { pieces: Math.round((quantite * info.pieces) / info.colis), approx: true };
}

// Additionne des pièces : inconnues (null) dès qu'une part est inconnue ; « environ » dès qu'une part est estimée
function cumulerPieces(cible, p) {
  const premier = !('pieces' in cible);
  cible.pieces = premier ? (p?.pieces ?? null) : cible.pieces === null || !p ? null : cible.pieces + p.pieces;
  cible.pieces_approx = (premier ? false : cible.pieces_approx) || !!p?.approx;
}

// Niveau des bobines WIP P1 (migration 056) par ligne d'import : « 2 », ou « 1 et 3 » si les bobines de la ligne diffèrent
async function niveauxWip(connexion, receptionIds) {
  const ids = [...new Set(receptionIds.filter(Boolean))];
  const niveaux = new Map();
  if (!ids.length) return niveaux;
  const [lignes] = await connexion.query(
    'SELECT reception_id, GROUP_CONCAT(DISTINCT niveau ORDER BY niveau SEPARATOR \' et \') AS niveau FROM retours_wip WHERE reception_id IN (?) AND niveau IS NOT NULL AND date_sortie IS NULL GROUP BY reception_id',
    [ids]
  );
  for (const l of lignes) niveaux.set(l.reception_id, String(l.niveau));
  return niveaux;
}

// Niveaux des bobines WIP encore au stock (migration 058), par ligne d'import : [{ niveau, emplacement }],
// la plus entamée d'abord (niveau 1, puis 2, puis 3 ; niveau inconnu à la fin)
async function bobinesWip(connexion, receptionIds) {
  const ids = [...new Set(receptionIds.filter(Boolean))];
  const parLigne = new Map();
  if (!ids.length) return parLigne;
  const [lignes] = await connexion.query(
    'SELECT reception_id, niveau, emplacement FROM retours_wip WHERE reception_id IN (?) AND date_sortie IS NULL ORDER BY niveau IS NULL, niveau, id',
    [ids]
  );
  for (const l of lignes) parLigne.set(l.reception_id, [...(parLigne.get(l.reception_id) ?? []), l]);
  return parLigne;
}

// Bobines d'une ligne de stock posée en `emplacement` : celles notées à cet emplacement d'abord, puis les autres
function bobinesIci(bobines, emplacement) {
  const liste = bobines ?? [];
  return [...liste.filter((b) => b.emplacement === emplacement), ...liste.filter((b) => b.emplacement !== emplacement)];
}

// Sortie : chaque bobine d'une place WIP reçoit niveau_min (le niveau le plus entamé de sa ligne, null si inconnu).
// L'ordre de sortie (rangement.js) prend le niveau 1, puis 2, puis 3.
async function marquerNiveauxWip(connexion, lignes) {
  const wip = lignes.filter((l) => l.type === 'bobine' && l.emplacement && estPlaceWip(l.emplacement));
  if (!wip.length) return lignes;
  const bobines = await bobinesWip(connexion, wip.map((l) => l.reception_id));
  return lignes.map((l) => {
    if (!wip.includes(l)) return l;
    const ici = bobinesIci(bobines.get(l.reception_id), l.emplacement).filter((b) => b.niveau !== null).slice(0, Number(l.quantite));
    return { ...l, niveau_min: ici.length ? Math.min(...ici.map((b) => Number(b.niveau))) : null };
  });
}

// Niveaux à prendre pour un prélèvement WIP de `quantite` bobines dont `deja` sont prises : « 1 », « 1 et 2 », ou null
function niveauxAPrendre(bobines, emplacement, quantite, deja = 0) {
  const ici = bobinesIci(bobines, emplacement).slice(0, quantite).slice(deja);
  const niv = [...new Set(ici.map((b) => b.niveau).filter((n) => n !== null))].sort();
  return niv.length ? niv.join(' et ') : null;
}

// Ajoute pieces / pieces_approx (et niveau_wip, bobines WIP P1) à des lignes de stock ({ reception_id, quantite }).
// Cartons de connecteurs entamés (sachets sortis, migration 062) : leurs pièces restantes seulement.
async function avecPieces(connexion, lignes) {
  const infos = await piecesParLigne(connexion, lignes.map((l) => l.reception_id));
  const niveaux = await niveauxWip(connexion, lignes.map((l) => l.reception_id));
  const sachets = await require('./cartons-entames').piecesSortiesParLigne(connexion, lignes.map((l) => l.reception_id));
  return lignes.map((l) => {
    const p = piecesDe(infos.get(l.reception_id), l.quantite);
    const sorties = sachets.get(`${l.reception_id}|${l.emplacement ?? ''}`) ?? 0;
    const pieces = p ? Math.max(p.pieces - sorties, 0) : null;
    return { ...l, pieces, pieces_approx: p?.approx ?? false, niveau_wip: niveaux.get(l.reception_id) ?? null };
  });
}

module.exports = { piecesDuTicket, piecesDuScan, piecesParLigne, piecesDe, avecPieces, cumulerPieces, niveauxWip, bobinesWip, marquerNiveauxWip, niveauxAPrendre };
