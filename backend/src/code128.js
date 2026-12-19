// Code-barres Code 128 (comme sur le ticket vert de l'entreprise : « Confezione » en Code 128).
// code128(texte) → largeurs des modules, en alternant barre, espace, barre… (start, données, clé de contrôle, stop).
// Que des chiffres (2 ou plus) : jeu C, deux chiffres par symbole (code plus court, barres plus larges, mieux lu) ;
// s'il reste un chiffre (nombre impair), passage au jeu B pour le dernier. Sinon jeu B (caractères ASCII 32 à 127).
const MOTIFS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];
const START_B = 104;
const START_C = 105;
const STOP = 106;
const CODE_B = 100; // dans le jeu C : passe au jeu B

function code128(texte) {
  const t = String(texte ?? '');
  if (!t) throw new Error('Code 128 : texte vide');
  const valeurs = [];
  if (/^\d{2,}$/.test(t)) {
    valeurs.push(START_C);
    const paires = t.length - (t.length % 2);
    for (let i = 0; i < paires; i += 2) valeurs.push(Number(t.slice(i, i + 2)));
    if (paires < t.length) valeurs.push(CODE_B, t.charCodeAt(paires) - 32);
  } else {
    valeurs.push(START_B);
    for (const c of t) {
      const code = c.charCodeAt(0);
      if (code < 32 || code > 127) throw new Error(`Code 128 : caractère non permis « ${c} »`);
      valeurs.push(code - 32);
    }
  }
  const cle = valeurs.reduce((s, v, i) => s + v * (i || 1), 0) % 103;
  valeurs.push(cle, STOP);
  return valeurs.flatMap((v) => [...MOTIFS[v]].map(Number));
}

// Dessine le code-barres dans un document PDFKit : les barres remplissent exactement le rectangle (x, y, largeur,
// hauteur), la largeur d'un module s'adapte ; la zone blanche autour (10 modules au moins) est laissée par la mise en page
function dessinerCode128(doc, texte, x, y, largeur, hauteur, couleur = '#000000') {
  const modules = code128(texte);
  const pas = largeur / modules.reduce((s, m) => s + m, 0);
  let cx = x;
  modules.forEach((m, i) => {
    if (i % 2 === 0) doc.rect(cx, y, m * pas, hauteur).fill(couleur);
    cx += m * pas;
  });
}

module.exports = { code128, dessinerCode128, MOTIFS };
