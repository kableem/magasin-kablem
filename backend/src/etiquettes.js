// Étiquettes QR des places de la zone tampon, imprimables depuis le web (même dessin que la planche
// complète de scripts/etiquettes-emplacements.js). Le QR contient seulement le code de la place (« T31 »).
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const { dessinerCode128 } = require('./code128');

const JAUNE = '#FFD21F';

// Écrit dans `sortie` (réponse HTTP) un PDF A4 de 12 étiquettes par page pour ces codes
async function pdfEtiquettesTampon(codes, sortie) {
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: 'Étiquettes QR · zone tampon', Author: 'Kab-lem Tunisia' } });
  doc.pipe(sortie);
  const L = doc.page.width;
  const H = doc.page.height;
  const marge = 28;
  const colonnes = 3;
  const lignes = 4;
  const ecart = 10;
  const haut = marge; // pas d'en-tête : la page ne contient que les étiquettes
  const largeur = (L - 2 * marge - (colonnes - 1) * ecart) / colonnes;
  const hauteur = (H - haut - marge - (lignes - 1) * ecart) / lignes;
  const parPage = colonnes * lignes;

  for (let debut = 0; debut < codes.length; debut += parPage) {
    if (debut) doc.addPage({ size: 'A4', margin: 0 });
    const page = codes.slice(debut, debut + parPage);

    for (let k = 0; k < page.length; k++) {
      const code = page[k];
      const x = marge + (k % colonnes) * (largeur + ecart);
      const y = haut + Math.floor(k / colonnes) * (hauteur + ecart);
      doc.save().lineWidth(0.6).dash(3, { space: 3 }).strokeColor('#9aa3b5').rect(x - 3, y - 3, largeur + 6, hauteur + 6).stroke().restore();
      doc.roundedRect(x, y, largeur, hauteur, 8).fill(JAUNE);
      doc.rect(x, y, 9, hauteur).fill('#111111');
      doc.fillColor('#111111').font('Helvetica-Bold').fontSize(40).text(code, x + 9, y + 10, { width: largeur - 9, align: 'center' });
      const cote = Math.min(largeur - 46, hauteur - 104);
      const qx = x + 9 + (largeur - 9 - cote) / 2;
      const qy = y + 60;
      const png = await QRCode.toBuffer(code, { errorCorrectionLevel: 'M', margin: 1, scale: 8, color: { dark: '#000000', light: '#ffffff' } });
      doc.roundedRect(qx - 6, qy - 6, cote + 12, cote + 12, 6).fill('#ffffff');
      doc.image(png, qx, qy, { width: cote, height: cote });
      doc.fillColor('#111111').font('Helvetica-Bold').fontSize(9).text('ATTENTE DE RANGEMENT', x + 9, y + hauteur - 30, { width: largeur - 9, align: 'center' });
      doc.fillColor('#333333').font('Helvetica').fontSize(8).text('Zone tampon (au sol)', x + 9, y + hauteur - 17, { width: largeur - 9, align: 'center' });
    }
  }
  doc.end();
}

// Étiquettes de cartons de cosses, au format des tickets verts (115 × 75 mm, une étiquette par page).
// QR : « référence;lot;pièces;JJ/MM/AAAA HH:MM:SS.mmm » (date système de la 1re impression : QR unique).
const MM = 72 / 25.4;
// separateurs : une page « PALETTE N° X » avant les cartons de chaque palette (impression de plusieurs cartons)
async function pdfEtiquettesCartons(cartons, sortie, { separateurs = false } = {}) {
  const L = 115 * MM;
  const H = 75 * MM;
  const doc = new PDFDocument({ size: [L, H], margin: 0, autoFirstPage: false, info: { Title: 'Étiquettes de cartons', Author: 'Kab-lem Tunisia' } });
  // Impression en taille réelle par défaut (pas « Ajuster à la page », qui agrandit l'étiquette)
  doc._root.data.ViewerPreferences = doc.ref({ PrintScaling: 'None' });
  doc.pipe(sortie);
  let paletteCourante;
  for (const c of cartons) {
    const m = 4 * MM;
    if (separateurs && (c.palette_id ?? null) !== paletteCourante) {
      paletteCourante = c.palette_id ?? null;
      // Page de séparation : la palette et la liste de ses cartons (à poser sur la palette avec ses étiquettes)
      const siens = cartons.filter((x) => (x.palette_id ?? null) === (c.palette_id ?? null));
      doc.addPage({ size: [L, H], margin: 0 });
      doc.lineWidth(2.5 * MM).strokeColor('#111111').rect(2.5 * MM, 2.5 * MM, L - 5 * MM, H - 5 * MM).stroke(); // cadre épais (peu d'encre)
      doc.fillColor('#111111').font('Helvetica-Bold').fontSize(13)
        .text(c.palette_numero ? (c.contenu === 'sachet' ? 'PALETTE DE CONNECTEURS' : 'PALETTE DE COSSES') : 'CARTONS SANS PALETTE', m, 7 * MM, { width: L - 2 * m, align: 'center' });
      if (c.palette_numero) doc.fontSize(78).text(`N° ${c.palette_numero}`, m, 13 * MM, { width: L - 2 * m, align: 'center' });
      doc.font('Helvetica-Bold').fontSize(11).text(`${siens.length} étiquette${siens.length > 1 ? 's' : ''} de carton${siens.length > 1 ? 's' : ''} : n° ${siens.map((x) => x.numero).join(', ')}`, m, 49 * MM, { width: L - 2 * m, align: 'center' });
      doc.font('Helvetica').fontSize(8).text(`Import ${c.numero_livraison ?? 'n° ' + c.import_id} · collez chaque étiquette sur son carton`, m, H - m - 4 * MM, { width: L - 2 * m, align: 'center' });
    }
    doc.addPage({ size: [L, H], margin: 0 });
    const cote = 32 * MM; // QR de 32 mm : bien lu par le téléphone, sans prendre toute l'étiquette
    const png = await QRCode.toBuffer(c.qr, { errorCorrectionLevel: 'M', margin: 1, scale: 10 });
    doc.image(png, m, m, { width: cote, height: cote });
    doc.fillColor('#111111').font('Helvetica').fontSize(6).text(c.qr, m, m + cote + 1.5 * MM, { width: cote, align: 'center' });
    // Texte à droite du QR
    const x = m + cote + 4 * MM;
    const l = L - x - m;
    let y = m;
    // Numéro de la palette : petit pavé noir en haut à droite (« P 1 »), le titre s'arrête avant lui
    const bl = c.palette_numero ? 13 * MM : 0;
    if (c.palette_numero) {
      const bh = 8 * MM;
      doc.rect(L - m - bl, m, bl, bh).fill('#111111');
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(5.5).text('PALETTE', L - m - bl, m + 1 * MM, { width: bl, align: 'center' });
      doc.fontSize(12).text(String(c.palette_numero), L - m - bl, m + 3.2 * MM, { width: bl, align: 'center' });
      doc.fillColor('#111111');
    }
    // Titre : réduit si besoin pour ne jamais passer sous le pavé de la palette
    const titre = c.contenu === 'sachet' ? `CARTON N° ${c.numero} · SACHETS` : `CARTON N° ${c.numero}`;
    const largeurTitre = l - bl - (bl ? 2 * MM : 0);
    doc.font('Helvetica-Bold').fontSize(12);
    let tailleTitre = 12;
    while (tailleTitre > 7 && doc.fontSize(tailleTitre).widthOfString(titre) > largeurTitre) tailleTitre -= 0.5;
    doc.fontSize(tailleTitre).fillColor('#111111').text(titre, x, y, { width: largeurTitre, lineBreak: false });
    y += 6.5 * MM;
    const ligne = (titre, valeur, taille = 13) => {
      doc.font('Helvetica').fontSize(7).fillColor('#444444').text(titre, x, y, { width: l });
      y += 3 * MM;
      // valeur sur une ligne : police réduite si elle est trop longue (référence longue)
      doc.font('Helvetica-Bold');
      while (taille > 8 && doc.fontSize(taille).widthOfString(String(valeur)) > l) taille -= 0.5;
      doc.fontSize(taille).fillColor('#111111').text(valeur, x, y, { width: l });
      y += taille + 4; // hauteur du texte, puis un petit espace
    };
    ligne('Codice Articolo', c.reference, 16);
    const mot = c.contenu === 'sachet' ? 'sachet' : 'cosse'; // carton de sachets de connecteurs (migration 046)
    const lots = c.lots?.length ? c.lots : [{ lot: c.lot }];
    if (lots.length === 1) ligne('Lotto', lots[0].lot, 11);
    else {
      // plusieurs lots dans le carton : lot 1, lot 2… avec leurs cosses et leurs pièces
      doc.font('Helvetica').fontSize(7).fillColor('#444444').text(`Lotto (${lots.length} lots)`, x, y, { width: l });
      y += 3 * MM;
      const taille = lots.length <= 3 ? 9 : lots.length <= 5 ? 7.5 : 6;
      lots.forEach((lt, k) => {
        const pc = lt.pieces !== null && lt.pieces !== undefined ? ` · ${String(lt.pieces).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} pc` : '';
        const detail = lt.cosses ? ` · ${lt.cosses} ${mot}${lt.cosses > 1 ? 's' : ''}${pc}` : '';
        doc.font('Helvetica-Bold').fontSize(taille).fillColor('#111111').text(`Lot ${k + 1} : ${lt.lot}${detail}`, x, y, { width: l });
        y += taille + 2;
      });
      y += 2;
    }
    const totalPieces = String(c.pieces).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); // « 15 000 »
    if (lots.length === 1) {
      ligne('Contenu', `${c.cosses} ${mot}${c.cosses > 1 ? 's' : ''}`, 12);
      ligne('Pièces', totalPieces, 12);
    } else {
      ligne('Total du carton', `${c.cosses} ${mot}${c.cosses > 1 ? 's' : ''} · ${totalPieces} pièces`, 11); // une ligne : place pour les lots
    }
    ligne('Imprimé le', c.date_etiquette, 9);
    doc.font('Helvetica').fontSize(6.5).fillColor('#444444')
      .text(`Import ${c.numero_livraison ?? 'n° ' + c.import_id}`, x, H - m - 3 * MM, { width: l });
  }
  doc.end();
}

// Nouveau ticket vert d'une bobine comptée à l'inventaire (migration 055) : la référence et la quantité viennent du
// ticket blanc du fournisseur. Même format que les étiquettes de cartons (115 × 75 mm). Le QR garde le format du
// ticket vert : « référence;quantité;colis;lot;suffixe ».
async function pdfTicketVert(t, sortie) {
  const L = 115 * MM;
  const H = 75 * MM;
  const doc = new PDFDocument({ size: [L, H], margin: 0, info: { Title: `Ticket ${t.reference}`, Author: 'Kab-lem Tunisia' } });
  doc._root.data.ViewerPreferences = doc.ref({ PrintScaling: 'None' });
  doc.pipe(sortie);
  const m = 4 * MM;
  const cote = 32 * MM;
  const png = await QRCode.toBuffer(t.qr, { errorCorrectionLevel: 'M', margin: 1, scale: 10 });
  doc.image(png, m, m, { width: cote, height: cote });
  doc.fillColor('#111111').font('Helvetica').fontSize(6).text(t.qr, m, m + cote + 1.5 * MM, { width: cote, align: 'center' });
  if (t.corrections?.length) {
    doc.font('Helvetica-Bold').fontSize(6.5).text('Corrigé d\'après le ticket blanc :', m, m + cote + 8 * MM, { width: cote });
    doc.font('Helvetica').fontSize(6.5);
    for (const c of t.corrections) doc.text(c, { width: cote });
  }
  const x = m + cote + 4 * MM;
  const l = L - x - m;
  let y = m;
  doc.font('Helvetica-Bold').fontSize(12).fillColor('#111111').text('TICKET BOBINE', x, y, { width: l, lineBreak: false });
  y += 6.5 * MM;
  const ligne = (titre, valeur, taille = 13) => {
    doc.font('Helvetica').fontSize(7).fillColor('#444444').text(titre, x, y, { width: l });
    y += 3 * MM;
    doc.font('Helvetica-Bold');
    while (taille > 8 && doc.fontSize(taille).widthOfString(String(valeur)) > l) taille -= 0.5;
    doc.fontSize(taille).fillColor('#111111').text(String(valeur), x, y, { width: l });
    y += taille + 4;
  };
  ligne('Codice Articolo', t.reference, 16);
  ligne('Lotto', t.lot, 11);
  ligne('Quantità', String(t.quantite).replace(/\B(?=(\d{3})+(?!\d))/g, ' '), 13);
  ligne('Colli', t.colis, 11);
  ligne('Imprimé le', t.date, 9);
  doc.font('Helvetica').fontSize(6.5).fillColor('#444444')
    .text(`Inventaire · emplacement ${t.emplacement}`, x, H - m - 3 * MM, { width: l });
  doc.end();
}

// Tickets de la correction des tickets (migration 060) : copie du ticket vert « ACCETTATO » de l'entreprise
// (décision du directeur, 2026-12-18 : l'auditeur ne doit voir aucune différence).
// Positions et tailles mesurées le 2026-12-18 sur une photo du vrai ticket (F0488 du 04/11/2026) collé à côté d'un de
// nos tickets imprimés ; la photo a été redressée en millimètres en prenant notre ticket comme règle :
//   - étiquette 106,7 × 76,2 mm ; écriture Helvetica (Arial), sans crénage, comme leur logiciel : 7 pt presque partout
//     (gras pour les libellés, le lot et le texte du QR), date 9 pt, ACCETTATO 10 pt gras, référence 12 pt gras,
//     Qtà Totale 6 pt gras, N° de suivi 6,5 pt à la place de leur petit chiffre en haut à droite ;
//   - cadre en traits fins (un point d'imprimante) : en haut, à droite, sous l'en-tête et sous le QR de la référence ;
//   - QR de la référence seule 11,8 mm (version 2 comme le leur), QR complet 15,2 mm ; codes-barres Code 128 de la
//     quantité (17,8 mm) et du lot (28,8 mm, notre lot) ; la quantité totale est la quantité du ticket (directeur) ;
//   - pas de « colis / nombre de colis » (le n° de colis reste dans le QR), nom du fournisseur laissé vide.
// Les positions ci-dessous sont dans le repère de l'étiquette (coin haut gauche, mm). La page PDF reste 115 × 75 mm et
// tout est décalé de TICKET_DECALAGE_X_MM / TICKET_DECALAGE_Y_MM (backend/.env, 2,2 et 0 par défaut) : sur l'imprimante
// Brother TJ du magasin (pilote : papier 117,6 × 75,9 mm, 300 dpi), PDF imprimé en « taille réelle », le bord gauche
// de l'étiquette tombe à 2,2 mm du bord gauche de la page. Le contenu s'arrête à 102 mm du bord : rien n'est coupé.
// t : { reference, quantite, lot, suffixe, qr, numero_suivi, date }
const reglage = (nom, defaut) => {
  const v = Number(String(process.env[nom] ?? '').trim().replace(',', '.'));
  return String(process.env[nom] ?? '').trim() !== '' && Number.isFinite(v) ? v : defaut;
};
async function pdfTicketsCorriges(tickets, sortie) {
  const DX = reglage('TICKET_DECALAGE_X_MM', 2.2);
  const DY = reglage('TICKET_DECALAGE_Y_MM', 0);
  const taillePage = [115 * MM, 75 * MM];
  const doc = new PDFDocument({ size: taillePage, margin: 0, autoFirstPage: false, info: { Title: 'Tickets', Author: 'Kab-lem Tunisia' } });
  doc._root.data.ViewerPreferences = doc.ref({ PrintScaling: 'None' });
  doc.pipe(sortie);
  const X = (v) => (v + DX) * MM;
  const Y = (v) => (v + DY) * MM;
  // texte sans crénage : chaque caractère à sa chasse normale (comme l'impression de l'entreprise) ;
  // x = début du texte (ancre « gauche »), sa fin (« droite ») ou son milieu (« centre ») ; base = ligne de base, en mm
  const ecrire = (valeur, x, base, taille, { gras = false, ancre = 'gauche', largeurMax } = {}) => {
    const s = String(valeur ?? '');
    if (!s) return;
    doc.font(gras ? 'Helvetica-Bold' : 'Helvetica').fontSize(taille);
    let chasses = [...s].map((c) => doc.widthOfString(c));
    let largeur = chasses.reduce((a, b) => a + b, 0);
    if (largeurMax && largeur > largeurMax * MM) { // référence très longue : plus petite pour garder sa place
      const k = (largeurMax * MM) / largeur;
      taille *= k;
      doc.fontSize(taille);
      chasses = chasses.map((c) => c * k);
      largeur *= k;
    }
    let cx = X(x) - (ancre === 'droite' ? largeur : ancre === 'centre' ? largeur / 2 : 0);
    const haut = Y(base) - (doc._font.ascender / 1000) * taille;
    [...s].forEach((c, i) => {
      if (c !== ' ') doc.text(c, cx, haut, { lineBreak: false });
      cx += chasses[i];
    });
  };
  const trait = (x1, y1, x2, y2) => doc.moveTo(X(x1), Y(y1)).lineTo(X(x2), Y(y2)).lineWidth(0.25).strokeColor('#000000').stroke();
  const qr = async (texte, x, y, taille, version) => {
    // dessiné en carrés (vectoriel) : bords nets à l'impression et PDF plus rapide qu'avec une image
    let code;
    try {
      code = QRCode.create(texte, { errorCorrectionLevel: 'M', version });
    } catch { // texte trop long pour la version demandée : version automatique
      code = QRCode.create(texte, { errorCorrectionLevel: 'M' });
    }
    const n = code.modules.size;
    const pas = (taille * MM) / n;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n;) {
        if (!code.modules.get(r, c)) { c++; continue; }
        const debut = c;
        while (c < n && code.modules.get(r, c)) c++;
        doc.rect(X(x) + debut * pas, Y(y) + r * pas, (c - debut) * pas, pas);
      }
    }
    doc.fill('#000000');
  };
  for (const t of tickets) {
    doc.addPage({ size: taillePage, margin: 0 });
    doc.fillColor('#000000');
    const total = t.quantite; // Qtà Totale = Confezione (demande du directeur)
    // cadre
    trait(0, 3.75, 102, 3.75);
    trait(102, 3.75, 102, 75);
    trait(20.5, 10.65, 102, 10.65);
    trait(0, 25.62, 102, 25.62);
    // en-tête : ACCETTATO, « Lotto <lot>-<suffixe>  / <total> », N° de suivi en petit dessous à droite
    ecrire('ACCETTATO', 16.33, 8.57, 10, { gras: true });
    ecrire('Lotto', 57.81, 8.49, 7, { gras: true });
    ecrire(`${t.lot}-${t.suffixe}  /`, 67.79, 8.48, 7, { gras: true });
    ecrire(total, 99.88, 8.65, 7, { gras: true, ancre: 'droite' });
    ecrire(t.numero_suivi, 100.13, 13.86, 6.5, { ancre: 'droite' });
    // Codice Articolo et le QR de la référence seule (celui que le filiste scanne pour une demande)
    ecrire('Codice Articolo', 1.54, 12.66, 7);
    await qr(t.reference, 23.95, 11.95, 11.8, 2);
    // date de la correction et référence
    ecrire(t.date, 3.33, 29.51, 9);
    ecrire(t.reference, 21.83, 29.98, 12, { gras: true, largeurMax: 78 });
    // quantité et son code-barres
    ecrire('Confezione', 1.59, 44.06, 7, { gras: true });
    ecrire(t.quantite, 18.32, 43.39, 7);
    dessinerCode128(doc, String(t.quantite), X(11.9), Y(45.85), 17.8 * MM, 12.15 * MM);
    // lot : numéro, code-barres, quantité totale
    ecrire(t.lot, 78.61, 34.35, 7, { gras: true, ancre: 'centre' });
    ecrire('Lotto', 52.46, 38.12, 7, { gras: true });
    dessinerCode128(doc, String(t.lot), X(62.2), Y(36.35), 28.8 * MM, 10.9 * MM);
    ecrire('Qtà Totale', 65.01, 50.4, 6, { gras: true });
    ecrire(total, 77.7, 50.44, 7);
    // QR complet « référence;quantité;colis;lot;suffixe » et son texte
    await qr(t.qr, 67.3, 53.7, 15.2);
    ecrire(t.qr, 99.84, 73.25, 7, { gras: true, ancre: 'droite' });
  }
  doc.end();
}

module.exports = { pdfEtiquettesTampon, pdfEtiquettesCartons, pdfTicketVert, pdfTicketsCorriges };
