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

// Tickets de la correction des tickets (migration 060) : même forme que le ticket vert « ACCETTATO » de l'entreprise
// (décision du directeur, 2026-12-18 : l'auditeur ne doit voir aucune différence). Une page de 115 × 75 mm par ticket.
//   - en haut : ACCETTATO, « Lotto <lot>-<suffixe> / <qté totale> », et le N° de suivi en petit sous la qté totale ;
//     la quantité totale est toujours la quantité du ticket (Confezione), demande du directeur ;
//   - Codice Articolo et le QR de la référence seule (celui que le filiste scanne pour une demande) ;
//   - la date, la référence en gros, Confezione et son code-barres Code 128 (pas de « colis / nombre de colis » :
//     retiré à la demande du directeur ; le n° de colis reste dans le QR) ;
//   - le code-barres « Lotto » et la Qtà Totale (en noir, comme le reste : demande du directeur) ; en bas à droite le QR complet et son texte ;
//   - le nom du fournisseur reste vide (inconnu pour un ticket refait).
// t : { reference, quantite, lot, suffixe, qr, numero_suivi, date }
async function pdfTicketsCorriges(tickets, sortie) {
  const L = 115 * MM;
  const H = 75 * MM;
  const doc = new PDFDocument({ size: [L, H], margin: 0, autoFirstPage: false, info: { Title: 'Tickets', Author: 'Kab-lem Tunisia' } });
  doc._root.data.ViewerPreferences = doc.ref({ PrintScaling: 'None' });
  doc.pipe(sortie);
  const mm = (v) => v * MM;
  const texte = (t, x, y, { taille = 9, gras = false, couleur = '#111111', largeur, align = 'left' } = {}) => {
    doc.font(gras ? 'Helvetica-Bold' : 'Helvetica').fontSize(taille).fillColor(couleur);
    if (largeur) while (taille > 6 && doc.widthOfString(String(t)) > mm(largeur)) doc.fontSize((taille -= 0.5));
    doc.text(String(t), mm(x), mm(y), { width: largeur ? mm(largeur) : undefined, align, lineBreak: false });
  };
  const ligne = (x1, y1, x2, y2) => doc.moveTo(mm(x1), mm(y1)).lineTo(mm(x2), mm(y2)).lineWidth(0.6).strokeColor('#111111').stroke();
  for (const t of tickets) {
    doc.addPage({ size: [L, H], margin: 0 });
    const total = t.quantite; // Qtà Totale = Confezione
    // bandeau du haut
    texte('ACCETTATO', 15, 2.4, { taille: 12, gras: true });
    texte('Lotto', 62, 2.6, { taille: 9.5 });
    texte(`${t.lot}-${t.suffixe}  /`, 71, 2.6, { taille: 9.5, gras: true });
    texte(total, 95, 2.6, { taille: 9.5, largeur: 16, align: 'right' });
    ligne(20, 6.8, 111, 6.8);
    texte(t.numero_suivi ?? '', 95, 8.2, { taille: 6.5, largeur: 16, align: 'right' }); // N° de suivi, petit
    // référence : libellé et QR de la référence seule
    texte('Codice Articolo', 1.5, 7.6, { taille: 9 });
    doc.image(await QRCode.toBuffer(t.reference, { errorCorrectionLevel: 'M', margin: 0, scale: 8 }), mm(24), mm(7.8), { width: mm(13), height: mm(13) });
    ligne(1, 22.3, 111, 22.3);
    texte(t.date, 1.5, 24.4, { taille: 11 });
    texte(t.reference, 24, 23.6, { taille: 15, gras: true, largeur: 50 });
    texte('Confezione', 1.5, 41.6, { taille: 10 });
    texte(t.quantite, 21, 41.2, { taille: 10.5 });
    dessinerCode128(doc, String(t.quantite), mm(3), mm(47), mm(30), mm(15));
    // code-barres du lot et quantité totale
    texte(t.lot, 74, 29.5, { taille: 10, largeur: 30, align: 'center' });
    texte('Lotto', 57.5, 35.2, { taille: 10 });
    dessinerCode128(doc, String(t.lot), mm(68), mm(33.5), mm(37), mm(12));
    texte('Qtà Totale', 71, 47.6, { taille: 9, gras: true });
    texte(total, 89, 47.4, { taille: 10.5 });
    // QR complet et son texte
    doc.image(await QRCode.toBuffer(t.qr, { errorCorrectionLevel: 'M', margin: 0, scale: 8 }), mm(78.5), mm(52.5), { width: mm(17), height: mm(17) });
    texte(t.qr, 60, 70.2, { taille: 10, gras: true, largeur: 52, align: 'right' });
  }
  doc.end();
}

module.exports = { pdfEtiquettesTampon, pdfEtiquettesCartons, pdfTicketVert, pdfTicketsCorriges };
