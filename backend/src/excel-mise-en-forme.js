// Mise en forme commune des fichiers Excel de la correction des tickets (rapport et journal) :
// en-tête bleu nuit, bordures fines, lignes alternées, dates Excel, impression en paysage sur une page de large.
const BLEU_NUIT = 'FF0D2150';
const BORD = { style: 'thin', color: { argb: 'FFD5DBE7' } };
const CADRE = { top: BORD, bottom: BORD, left: BORD, right: BORD };
const ZEBRE = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F6FA' } };

// « 2026-12-19T08:05:00 » → date Excel (écrite telle quelle, sans décalage d'heure)
const dateExcel = (iso) => (iso ? new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), +iso.slice(11, 13) || 0, +iso.slice(14, 16) || 0)) : null);

function styleEntete(ligne, nbColonnes) {
  ligne.height = 34;
  for (let i = 1; i <= nbColonnes; i++) {
    const c = ligne.getCell(i);
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLEU_NUIT } };
    c.alignment = { vertical: 'middle', wrapText: true };
    c.border = CADRE;
  }
}

// écrit un tableau à partir de la ligne « debut » : colonnes [{ header, key, numFmt, gras, couleur(v, ligne) }]
// renvoie le numéro de la dernière ligne écrite
function ecrireTableau(ws, debut, colonnes, lignes) {
  const entete = ws.getRow(debut);
  colonnes.forEach((c, i) => { entete.getCell(i + 1).value = c.header; });
  styleEntete(entete, colonnes.length);
  lignes.forEach((valeurs, k) => {
    const r = ws.getRow(debut + 1 + k);
    colonnes.forEach((c, i) => {
      const cell = r.getCell(i + 1);
      const v = valeurs[c.key];
      cell.value = v ?? null;
      if (c.numFmt) cell.numFmt = c.numFmt;
      const couleur = c.couleur?.(v, valeurs);
      if (c.gras || couleur) cell.font = { bold: !!c.gras, ...(couleur ? { color: { argb: couleur } } : {}) };
      if (c.retour) cell.alignment = { wrapText: true, vertical: 'top' };
      cell.border = CADRE;
      if (k % 2) cell.fill = ZEBRE;
    });
  });
  return debut + lignes.length;
}

// une feuille = un tableau : largeurs, filtre, volets figés, mise en page
function feuilleTableau(ws, colonnes, lignes, { ligneEntete = 1 } = {}) {
  colonnes.forEach((c, i) => { ws.getColumn(i + 1).width = c.width ?? 12; });
  ecrireTableau(ws, ligneEntete, colonnes, lignes);
  ws.views = [{ state: 'frozen', ySplit: ligneEntete }];
  ws.autoFilter = { from: { row: ligneEntete, column: 1 }, to: { row: ligneEntete, column: colonnes.length } };
  miseEnPage(ws);
}

function miseEnPage(ws) {
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } };
  ws.headerFooter = { oddFooter: '&LKab-lem Tunisia · Correction des tickets&RPage &P / &N' };
}

// bandeau de titre sur plusieurs colonnes
function bandeau(ws, ligne, nbColonnes, texte, { taille = 16, fond = BLEU_NUIT, couleur = 'FFFFFFFF', hauteur = 30, italique = false } = {}) {
  ws.mergeCells(ligne, 1, ligne, nbColonnes);
  const c = ws.getCell(ligne, 1);
  c.value = texte;
  c.font = { bold: !italique, italic: italique, size: taille, color: { argb: couleur } };
  if (fond) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fond } };
  c.alignment = { vertical: 'middle', wrapText: true, indent: 1 };
  ws.getRow(ligne).height = hauteur;
}

const argb = (hex) => `FF${String(hex).replace('#', '').toUpperCase()}`;
const ROUGE = 'FFB42318';
const VERT = 'FF1C7C3C';

module.exports = { BLEU_NUIT, BORD, CADRE, ZEBRE, ROUGE, VERT, dateExcel, styleEntete, ecrireTableau, feuilleTableau, miseEnPage, bandeau, argb };
