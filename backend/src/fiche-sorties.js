// Fichier des sorties de bobines (2026-12-16) : le tableau que le magasin tenait à la main dans Excel.
// Une ligne par bobine sortie : ARTICLE, QTE, P PRIS (n° de l'emplacement), DATE, STOCKAGE, SORTIE, H DEMANDE, H SORTIE.
//   - bobine WIP P1 (niveau 0 des blocs E à G) : STOCKAGE « WIP P1 », QTE = son niveau (1, 2 ou 3) ;
//   - bobine neuve (blocs A à D, ou ailleurs) : STOCKAGE « MP », QTE = ses pièces (ticket scanné à la sortie,
//     sinon ticket de réception ou stdpack de l'import Excel ; vide si inconnues).
// Les bobines d'une même demande de la production forment un groupe : son heure de demande et son heure de sortie.
// Même fichier pour les cosses (famille 'cosse') : une ligne par colis, QTE = pièces de son ticket, STOCKAGE toujours « MP ».
const { estPlaceWip, nomEmplacement } = require('./plan');
const { piecesParLigne, piecesDe, piecesDuScan } = require('./pieces');

const jour = (texte) => (/^\d{4}-\d{2}-\d{2}$/.test(String(texte ?? '')) ? String(texte) : null);
const lotDeBase = (lot) => String(lot ?? '').trim().replace(/-\d+$/, '');

// { du, au } (AAAA-MM-JJ, aujourd'hui par défaut) → { du, au, groupes: [{ h_demande, h_sortie, lignes: [...] }], lignes }
async function ficheBobines(connexion, { du, au, famille } = {}) {
  const type = famille === 'cosse' ? 'cosse' : 'bobine';
  const [[{ aujourdhui }]] = await connexion.query("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS aujourdhui");
  const debut = jour(du) ?? aujourdhui;
  const fin = jour(au) ?? debut;
  const [exports] = await connexion.query(
    `SELECT e.id, e.reference, e.quantite, e.destination, DATE_FORMAT(e.date_export, '%Y-%m-%dT%H:%i:%s') AS date_export
     FROM exports e WHERE e.type = ? AND DATE(e.date_export) BETWEEN ? AND ? ORDER BY e.date_export, e.id`,
    [type, debut, fin]
  );
  if (!exports.length) return { du: debut, au: fin, famille: type, groupes: [], lignes: 0 };
  const ids = exports.map((e) => e.id);
  const [details] = await connexion.query(
    'SELECT id, export_id, reception_id, lot, emplacement, quantite FROM export_details WHERE export_id IN (?) ORDER BY id',
    [ids]
  );
  // niveaux des bobines WIP notées sorties (migration 058)
  const [wip] = await connexion.query(
    'SELECT export_id, reception_id, niveau FROM retours_wip WHERE export_id IN (?) ORDER BY niveau IS NULL, niveau, id',
    [ids]
  );
  // tickets scannés à la sortie sur le mobile : les pièces exactes de chaque bobine neuve
  const [tickets] = await connexion.query(
    `SELECT p.export_id, c.lot, c.pieces, c.qr_brut, c.emplacement_scanne
     FROM controles_mobile c JOIN preparations_export p ON p.id = c.preparation_id
     WHERE p.export_id IN (?) AND c.controle = 'export' AND c.resultat IN ('prelevement_ok', 'sortie_terminee')
     ORDER BY c.id`,
    [ids]
  );
  for (const t of tickets) t.pieces = piecesDuScan(t);
  const [demandes] = await connexion.query(
    `SELECT id, groupe, export_id, DATE_FORMAT(date_demande, '%Y-%m-%dT%H:%i:%s') AS date_demande
     FROM demandes_materiel WHERE export_id IN (?)`,
    [ids]
  );
  const infos = await piecesParLigne(connexion, details.map((d) => d.reception_id));
  const [tousNiveaux] = await connexion.query(
    'SELECT reception_id, MIN(niveau) AS niveau FROM retours_wip WHERE reception_id IN (?) AND niveau IS NOT NULL GROUP BY reception_id',
    [[...new Set(details.map((d) => d.reception_id)), 0]]
  );
  const niveauLigne = new Map(tousNiveaux.map((x) => [x.reception_id, Number(x.niveau)]));

  const groupes = new Map();
  for (const e of exports) {
    const d = demandes.find((x) => x.export_id === e.id);
    const cle = d ? `d${d.groupe ?? d.id}` : `e${e.id}`;
    if (!groupes.has(cle)) groupes.set(cle, { h_demande: null, h_sortie: null, lignes: [] });
    const g = groupes.get(cle);
    if (d && (!g.h_demande || d.date_demande < g.h_demande)) g.h_demande = d.date_demande;
    if (!g.h_sortie || e.date_export > g.h_sortie) g.h_sortie = e.date_export;
    const niveaux = wip.filter((x) => x.export_id === e.id);
    const scans = tickets.filter((x) => x.export_id === e.id && x.pieces !== null && !(type === 'bobine' && x.emplacement_scanne && estPlaceWip(x.emplacement_scanne)));
    for (const det of details.filter((x) => x.export_id === e.id)) {
      const enWip = type === 'bobine' && !!det.emplacement && estPlaceWip(det.emplacement);
      for (let i = 0; i < Number(det.quantite); i++) {
        let qte = null;
        if (enWip) {
          const k = niveaux.findIndex((x) => x.reception_id === det.reception_id);
          const pris = k >= 0 ? niveaux.splice(k, 1)[0] : niveaux.shift();
          // sortie d'avant la migration 058 : le plus petit niveau connu de sa ligne ; jamais les pièces du ticket
          qte = pris?.niveau ?? niveauLigne.get(det.reception_id) ?? null;
        } else {
          // le ticket scanné de ce lot à cet emplacement, sinon de ce lot
          let k = scans.findIndex((x) => lotDeBase(x.lot) === lotDeBase(det.lot) && x.emplacement_scanne === det.emplacement);
          if (k < 0) k = scans.findIndex((x) => lotDeBase(x.lot) === lotDeBase(det.lot));
          const scan = k >= 0 ? scans.splice(k, 1)[0] : null;
          qte = scan?.pieces ?? piecesDe(infos.get(det.reception_id), 1)?.pieces ?? null;
        }
        g.lignes.push({
          export_id: e.id,
          article: e.reference,
          qte,
          p_pris: det.emplacement ? nomEmplacement(det.emplacement) : 'MP',
          date: e.date_export.slice(0, 10),
          stockage: enWip ? 'WIP P1' : 'MP',
          sortie: 'SORTIE',
          destination: e.destination,
        });
      }
    }
  }
  const liste = [...groupes.values()].filter((g) => g.lignes.length);
  return { du: debut, au: fin, famille: type, groupes: liste, lignes: liste.reduce((t, g) => t + g.lignes.length, 0) };
}

const heure = (iso) => (iso ? iso.slice(11, 16) : '');
const dateFr = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');

// Classeur Excel, mise en page du fichier du magasin (groupes : H DEMANDE et H SORTIE fusionnées)
async function excelBobines(fiche) {
  const ExcelJS = require('exceljs');
  const classeur = new ExcelJS.Workbook();
  classeur.creator = 'Magasin Kablem';
  const f = classeur.addWorksheet(fiche.famille === 'cosse' ? 'Sorties cosses' : 'Sorties bobines', { views: [{ state: 'frozen', ySplit: 1 }] });
  f.columns = [
    { header: 'ARTICLE', width: 30 }, { header: 'QTE', width: 9 }, { header: 'P PRIS', width: 10 }, { header: 'DATE', width: 12 },
    { header: 'STOCKAGE', width: 12 }, { header: '', width: 10 }, { header: 'H DEMANDE', width: 12 }, { header: 'H SORTIE', width: 12 },
  ];
  const bord = { style: 'thin', color: { argb: 'FF000000' } };
  const cadre = { top: bord, left: bord, bottom: bord, right: bord };
  const entete = f.getRow(1);
  entete.font = { bold: true };
  entete.alignment = { horizontal: 'center', vertical: 'middle' };
  entete.eachCell((c) => { c.border = cadre; });
  const VERT = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00B050' } };
  let n = 2;
  for (const g of fiche.groupes) {
    const premiere = n;
    for (const l of g.lignes) {
      const r = f.getRow(n);
      r.values = [l.article, l.qte ?? '', l.p_pris, dateFr(l.date), l.stockage, l.sortie];
      r.getCell(1).font = { bold: true };
      for (let c = 1; c <= 8; c++) {
        r.getCell(c).border = cadre;
        r.getCell(c).alignment = { horizontal: 'center', vertical: 'middle' };
      }
      if (l.stockage === 'MP' && fiche.famille !== 'cosse') { r.getCell(2).fill = VERT; r.getCell(5).fill = VERT; } // bobine neuve en vert
      n++;
    }
    f.getCell(premiere, 7).value = heure(g.h_demande);
    f.getCell(premiere, 8).value = heure(g.h_sortie);
    if (n - 1 > premiere) {
      f.mergeCells(premiere, 7, n - 1, 7);
      f.mergeCells(premiere, 8, n - 1, 8);
    }
    for (const c of [7, 8]) {
      f.getCell(premiere, c).alignment = { horizontal: 'center', vertical: 'middle' };
      f.getCell(premiere, c).border = { top: { style: 'medium' }, left: { style: 'medium' }, bottom: { style: 'medium' }, right: { style: 'medium' } };
    }
  }
  return classeur;
}

module.exports = { ficheBobines, excelBobines };
