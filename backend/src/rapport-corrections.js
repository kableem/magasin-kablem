// Rapport de la correction des tickets pour la direction (décision du 2026-12-17) : ce qui a été contrôlé, les
// anomalies trouvées, classées par motif (doublon, quantité fausse, référence fausse, ticket incomplet, QR illisible,
// sans étiquette), par famille, par référence, par jour et par personne, avec le détail de chaque correction.
// Les mêmes chiffres en JSON (page web), en PDF (A4) et en Excel.
const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');
const { lireTicket } = require('./ticket');

const MOTIFS = [
  { cle: 'doublon', libelle: 'Ticket en double', description: 'Le même ticket était collé sur plusieurs produits.', couleur: '#B42318' },
  { cle: 'quantite', libelle: 'Quantité fausse', description: 'La quantité du ticket ne correspondait pas au produit (souvent corrigée au stylo).', couleur: '#1A5BB5' },
  { cle: 'reference', libelle: 'Référence fausse', description: 'La référence du ticket ne correspondait pas au produit.', couleur: '#9A5B00' },
  { cle: 'incomplet', libelle: 'Ticket incomplet', description: 'Ticket sans n° de colis : le produit ne pouvait pas être identifié de façon unique.', couleur: '#C26A00' },
  { cle: 'illisible', libelle: 'QR illisible', description: 'Le QR du ticket ne se lisait pas.', couleur: '#6C3FB5' },
  { cle: 'sans_etiquette', libelle: 'Sans étiquette', description: 'Produit sans aucun ticket.', couleur: '#45506B' },
];
const FAMILLES = { bobine: 'Bobines', cosse: 'Cosses', connecteur: 'Connecteurs' };

// Motif d'une ligne (null : ticket conforme, gardé tel quel)
function motifDe(l) {
  if (l.type === 'bon') return null;
  if (l.type === 'quantite') return 'quantite';
  if (l.type === 'sans_ticket') return l.motif === 'illisible' ? 'illisible' : 'sans_etiquette';
  return l.motif ?? 'reference';
}

// « REF|lot-suffixe|colis » → { lot, colis }
function ancienTicket(cle) {
  const m = /^.*\|(\d+)-(\d+)\|(\d+)$/.exec(String(cle ?? ''));
  return m ? { lot: m[1], suffixe: m[2], colis: Number(m[3]) } : { lot: null, suffixe: null, colis: null };
}

const pourcent = (n, total) => (total ? Math.round((1000 * n) / total) / 10 : 0);
const dateFr = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
const heure = (iso) => (iso ? iso.slice(11, 16) : '');
const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function construireRapport(connexion, { du, au } = {}) {
  const conditions = [];
  const valeurs = [];
  if (DATE.test(String(du ?? ''))) { conditions.push('c.date_scan >= ?'); valeurs.push(`${du} 00:00:00`); }
  if (DATE.test(String(au ?? ''))) { conditions.push('c.date_scan <= ?'); valeurs.push(`${au} 23:59:59`); }
  const [brutes] = await connexion.query(
    `SELECT c.id, c.type, c.motif, c.reference, c.famille, c.quantite, c.lot, c.colis, c.suffixe, c.numero_suivi,
            c.reference_ancienne, c.quantite_ancienne, c.ticket_ancien, c.ticket, c.qr_ancien,
            DATE_FORMAT(c.date_scan, '%Y-%m-%dT%H:%i:%s') AS date_scan, u.matricule
     FROM corrections_tickets c LEFT JOIN utilisateurs u ON u.id = c.utilisateur_id
     ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
     ORDER BY c.date_scan, c.id`,
    valeurs
  );
  const lignes = brutes.map((l) => {
    const a = l.ticket_ancien ? ancienTicket(l.ticket_ancien) : { lot: lireTicket(l.qr_ancien)?.lot ?? null, colis: null };
    const motif = motifDe(l);
    return {
      ...l, motif_rapport: motif, lot_ancien: a.lot, colis_ancien: a.colis,
      ecart: l.quantite_ancienne != null && l.quantite_ancienne !== l.quantite ? l.quantite - l.quantite_ancienne : null,
    };
  });
  const total = lignes.length;
  const anomalies = lignes.filter((l) => l.motif_rapport);
  const conformes = total - anomalies.length;

  const motifs = MOTIFS.map((m) => {
    const n = anomalies.filter((l) => l.motif_rapport === m.cle).length;
    return { ...m, nombre: n, pourcentage: pourcent(n, total), part_anomalies: pourcent(n, anomalies.length) };
  });

  const familles = Object.entries(FAMILLES).map(([famille, libelle]) => {
    const f = lignes.filter((l) => l.famille === famille);
    const a = f.filter((l) => l.motif_rapport).length;
    return { famille, libelle, total: f.length, conformes: f.length - a, anomalies: a, taux: pourcent(a, f.length) };
  }).filter((f) => f.total);

  // références avec le plus d'anomalies (référence d'origine du ticket, sinon la référence corrigée)
  const parRef = new Map();
  for (const l of lignes) {
    const ref = l.reference_ancienne ?? l.reference;
    const r = parRef.get(ref) ?? { reference: ref, famille: l.famille, total: 0, anomalies: 0, motifs: {} };
    r.total++;
    if (l.motif_rapport) {
      r.anomalies++;
      r.motifs[l.motif_rapport] = (r.motifs[l.motif_rapport] ?? 0) + 1;
    }
    parRef.set(ref, r);
  }
  const references = [...parRef.values()].filter((r) => r.anomalies)
    .sort((a, b) => b.anomalies - a.anomalies || a.reference.localeCompare(b.reference)).slice(0, 15)
    .map((r) => ({ ...r, taux: pourcent(r.anomalies, r.total) }));

  // doublons : combien de produits portaient le même ticket (le premier produit gardé + chaque doublon)
  const groupes = new Map();
  for (const l of lignes.filter((x) => x.motif_rapport === 'doublon')) {
    const g = groupes.get(l.ticket_ancien) ?? { ticket: l.ticket_ancien, reference: l.reference_ancienne, lot: l.lot_ancien, colis: l.colis_ancien, produits: 1 };
    g.produits++;
    groupes.set(l.ticket_ancien, g);
  }
  const listeGroupes = [...groupes.values()].sort((a, b) => b.produits - a.produits || String(a.reference).localeCompare(String(b.reference)));
  const doublons = {
    tickets: listeGroupes.length,
    produits: listeGroupes.reduce((s, g) => s + g.produits, 0),
    max: listeGroupes[0]?.produits ?? 0,
    groupes: listeGroupes.slice(0, 15),
  };

  // écarts de quantité (tous les produits dont la quantité a changé)
  const avecEcart = lignes.filter((l) => l.ecart != null);
  const quantites = {
    produits: avecEcart.length,
    en_plus: avecEcart.filter((l) => l.ecart > 0).reduce((s, l) => s + l.ecart, 0),
    en_moins: avecEcart.filter((l) => l.ecart < 0).reduce((s, l) => s + l.ecart, 0),
  };

  const parCle = (cle) => {
    const m = new Map();
    for (const l of lignes) {
      const k = cle(l);
      const x = m.get(k) ?? { cle: k, total: 0, anomalies: 0 };
      x.total++;
      if (l.motif_rapport) x.anomalies++;
      m.set(k, x);
    }
    return [...m.values()].map((x) => ({ ...x, taux: pourcent(x.anomalies, x.total) }));
  };
  const jours = parCle((l) => l.date_scan.slice(0, 10)).sort((a, b) => a.cle.localeCompare(b.cle)).map(({ cle, ...x }) => ({ date: cle, ...x }));
  const equipe = parCle((l) => l.matricule ?? '—').sort((a, b) => b.total - a.total).map(({ cle, ...x }) => ({ matricule: cle, ...x }));

  const details = {};
  for (const m of MOTIFS) {
    details[m.cle] = anomalies.filter((l) => l.motif_rapport === m.cle).map((l) => ({
      numero_suivi: l.numero_suivi, date: l.date_scan, matricule: l.matricule,
      reference_ancienne: l.reference_ancienne, quantite_ancienne: l.quantite_ancienne, lot_ancien: l.lot_ancien, colis_ancien: l.colis_ancien,
      qr_ancien: l.motif_rapport === 'illisible' ? l.qr_ancien : null,
      reference: l.reference, quantite: l.quantite, lot: `${l.lot}-${l.suffixe}`, colis: l.colis, famille: l.famille, ecart: l.ecart,
    }));
  }

  return {
    edite_le: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19),
    periode: { du: DATE.test(String(du ?? '')) ? du : null, au: DATE.test(String(au ?? '')) ? au : null, premier: lignes[0]?.date_scan ?? null, dernier: lignes.at(-1)?.date_scan ?? null },
    total, conformes, anomalies: anomalies.length, taux_conformes: pourcent(conformes, total), taux_anomalies: pourcent(anomalies.length, total),
    tickets_imprimes: anomalies.length,
    motifs, familles, references, doublons, quantites, jours, equipe, details,
  };
}

const periodeTexte = (r) => {
  const du = r.periode.du ?? r.periode.premier?.slice(0, 10);
  const au = r.periode.au ?? r.periode.dernier?.slice(0, 10);
  return du ? `du ${dateFr(du)} au ${dateFr(au ?? du)}` : 'aucun produit contrôlé';
};
const nombre = (n) => String(n ?? '').replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const pct = (p) => `${String(p).replace('.', ',')} %`;
const pluriel = (n, un, plusieurs) => `${nombre(n)} ${n > 1 ? plusieurs : un}`;
const signe = (n) => (n > 0 ? `+${nombre(n)}` : n < 0 ? `-${nombre(-n)}` : '0');

// Le résumé en quelques phrases (en haut du PDF et de l'Excel)
function resume(r) {
  if (!r.total) return 'Aucun produit contrôlé sur cette période.';
  const ecarts = [r.quantites.en_plus ? `${nombre(r.quantites.en_plus)} pièces en plus` : '', r.quantites.en_moins ? `${nombre(-r.quantites.en_moins)} pièces en moins` : ''].filter(Boolean);
  return `Sur ${pluriel(r.total, 'produit contrôlé', 'produits contrôlés')}, ${nombre(r.anomalies)} ${r.anomalies > 1 ? 'portaient' : 'portait'} un ticket faux ou absent (${pct(r.taux_anomalies)}). ` +
    (r.anomalies ? 'Chaque produit en anomalie a reçu un nouveau ticket unique. ' : '') +
    (r.doublons.tickets ? `${pluriel(r.doublons.tickets, 'ticket était collé', 'tickets étaient collés')} sur plusieurs produits (jusqu'à ${r.doublons.max} produits pour un même ticket). ` : '') +
    (r.quantites.produits ? `${pluriel(r.quantites.produits, 'produit avait une quantité différente de son ticket', 'produits avaient une quantité différente de leur ticket')}${ecarts.length ? ` (écart : ${ecarts.join(', ')})` : ''}.` : '');
}

// ---------- PDF (A4) ----------
async function pdfRapport(r, sortie) {
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: 'Rapport de correction des tickets', Author: 'Kab-lem Tunisia' } });
  doc.pipe(sortie);
  const L = doc.page.width;
  const g = 40;
  const largeur = L - 2 * g;
  const bas = () => doc.page.height - 50;
  const place = (h) => { if (doc.y + h > bas()) { doc.addPage(); doc.y = g; } };

  // en-tête
  doc.rect(0, 0, L, 92).fill('#0D2150');
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(20).text('Rapport de correction des tickets', g, 26);
  doc.font('Helvetica').fontSize(11).text(`Magasin Kab-lem Tunisia · ${periodeTexte(r)} · édité le ${dateFr(r.edite_le)} à ${heure(r.edite_le)}`, g, 56);
  doc.y = 112;

  const titre = (t) => {
    place(40);
    doc.moveDown(0.6);
    doc.font('Helvetica-Bold').fontSize(13.5).fillColor('#0D2150').text(t, g, doc.y);
    doc.moveTo(g, doc.y + 2).lineTo(g + largeur, doc.y + 2).lineWidth(1).strokeColor('#D5DBE7').stroke();
    doc.moveDown(0.5);
  };

  // chiffres clés
  const cases = [
    ['Produits contrôlés', nombre(r.total), '#0D2150'],
    ['Tickets conformes', `${nombre(r.conformes)} (${pct(r.taux_conformes)})`, '#1C7C3C'],
    ['Anomalies corrigées', `${nombre(r.anomalies)} (${pct(r.taux_anomalies)})`, '#B42318'],
    ['Nouveaux tickets imprimés', nombre(r.tickets_imprimes), '#9A5B00'],
  ];
  const lc = (largeur - 3 * 8) / 4;
  const y0 = doc.y;
  cases.forEach(([t, v, c], i) => {
    const x = g + i * (lc + 8);
    doc.roundedRect(x, y0, lc, 58, 6).fill('#F4F6FA');
    doc.rect(x, y0, 4, 58).fill(c);
    doc.fillColor('#5B6478').font('Helvetica').fontSize(8.5).text(t, x + 10, y0 + 9, { width: lc - 16 });
    doc.fillColor(c).font('Helvetica-Bold').fontSize(15).text(v, x + 10, y0 + 28, { width: lc - 16 });
  });
  doc.y = y0 + 70;
  doc.font('Helvetica').fontSize(10).fillColor('#2A3245').text(
    resume(r),
    g, doc.y, { width: largeur, lineGap: 2 }
  );

  // tableau générique
  const tableau = (colonnes, lignes, { taille = 8.5 } = {}) => {
    const total = colonnes.reduce((s, c) => s + c.l, 0);
    const k = largeur / total;
    const ecrireLigne = (valeurs, entete = false, fond = null) => {
      const h = taille + 9;
      place(h + (entete ? h : 0));
      const y = doc.y;
      if (fond) doc.rect(g, y, largeur, h).fill(fond);
      let x = g;
      colonnes.forEach((c, i) => {
        const w = c.l * k;
        doc.fillColor(entete ? '#FFFFFF' : (c.couleur?.(valeurs[i]) ?? '#1D2433')).font(entete || c.gras ? 'Helvetica-Bold' : 'Helvetica').fontSize(taille)
          .text(String(valeurs[i] ?? ''), x + 4, y + 4.5, { width: w - 8, height: taille + 2, align: c.droite ? 'right' : 'left', ellipsis: true });
        x += w;
      });
      doc.y = y + h;
    };
    const entete = () => {
      place(2 * (taille + 9));
      doc.rect(g, doc.y, largeur, taille + 9).fill('#0D2150');
      ecrireLigne(colonnes.map((c) => c.titre), true);
    };
    entete();
    lignes.forEach((v, i) => {
      if (doc.y + taille + 9 > bas()) { doc.addPage(); doc.y = g; entete(); }
      ecrireLigne(v, false, i % 2 ? '#F4F6FA' : null);
    });
    doc.x = g;
  };

  // les anomalies par motif, avec une barre
  titre('Anomalies par motif de correction');
  const maxMotif = Math.max(1, ...r.motifs.map((m) => m.nombre));
  for (const m of r.motifs) {
    place(34);
    const y = doc.y;
    doc.fillColor('#1D2433').font('Helvetica-Bold').fontSize(10).text(m.libelle, g, y, { width: 130 });
    doc.font('Helvetica').fontSize(8).fillColor('#5B6478').text(m.description, g, y + 13, { width: 200 });
    const xb = g + 210;
    const lb = largeur - 210 - 95;
    doc.roundedRect(xb, y + 3, lb, 12, 3).fill('#EEF1F7');
    if (m.nombre) doc.roundedRect(xb, y + 3, Math.max(4, (lb * m.nombre) / maxMotif), 12, 3).fill(m.couleur);
    doc.fillColor(m.couleur).font('Helvetica-Bold').fontSize(10.5)
      .text(`${nombre(m.nombre)}  (${pct(m.pourcentage)})`, xb + lb + 6, y + 3, { width: 89, align: 'right' });
    doc.y = y + 36;
  }

  if (r.familles.length) {
    titre('Par famille de produit');
    tableau(
      [{ titre: 'Famille', l: 3, gras: true }, { titre: 'Contrôlés', l: 2, droite: true }, { titre: 'Conformes', l: 2, droite: true },
        { titre: 'Anomalies', l: 2, droite: true, couleur: () => '#B42318' }, { titre: 'Taux d\'anomalie', l: 2, droite: true }],
      r.familles.map((f) => [f.libelle, nombre(f.total), nombre(f.conformes), nombre(f.anomalies), pct(f.taux)])
    );
  }

  if (r.references.length) {
    titre('Références avec le plus d\'anomalies');
    tableau(
      [{ titre: 'Référence', l: 4, gras: true }, { titre: 'Famille', l: 2 }, { titre: 'Contrôlés', l: 1.6, droite: true },
        { titre: 'Anomalies', l: 1.6, droite: true, couleur: () => '#B42318' }, { titre: 'Taux', l: 1.4, droite: true }, { titre: 'Motifs', l: 5 }],
      r.references.map((x) => [x.reference, FAMILLES[x.famille] ?? x.famille, nombre(x.total), nombre(x.anomalies), pct(x.taux),
        Object.entries(x.motifs).map(([k, n]) => `${MOTIFS.find((m) => m.cle === k)?.libelle ?? k} ${n}`).join(', ')])
    );
  }

  if (r.doublons.groupes.length) {
    titre('Tickets collés sur plusieurs produits');
    tableau(
      [{ titre: 'Référence', l: 4, gras: true }, { titre: 'Lot', l: 2.5 }, { titre: 'Colis', l: 1.2, droite: true }, { titre: 'Produits avec ce ticket', l: 3, droite: true, couleur: () => '#B42318' }],
      r.doublons.groupes.map((d) => [d.reference, d.lot, d.colis, d.produits])
    );
  }

  if (r.jours.length > 1 || r.equipe.length > 1) {
    titre('Avancement');
    if (r.jours.length) {
      tableau(
        [{ titre: 'Jour', l: 3 }, { titre: 'Produits contrôlés', l: 3, droite: true }, { titre: 'Anomalies', l: 3, droite: true }, { titre: 'Taux', l: 2, droite: true }],
        r.jours.map((j) => [dateFr(j.date), nombre(j.total), nombre(j.anomalies), pct(j.taux)])
      );
      doc.moveDown(0.6);
    }
    tableau(
      [{ titre: 'Matricule', l: 3 }, { titre: 'Produits contrôlés', l: 3, droite: true }, { titre: 'Anomalies trouvées', l: 3, droite: true }, { titre: 'Taux', l: 2, droite: true }],
      r.equipe.map((e) => [e.matricule, nombre(e.total), nombre(e.anomalies), pct(e.taux)])
    );
  }

  // le détail : une partie par motif (les preuves)
  for (const m of r.motifs.filter((x) => x.nombre)) {
    doc.addPage();
    doc.y = g;
    doc.rect(g, doc.y, 5, 22).fill(m.couleur);
    doc.fillColor('#0D2150').font('Helvetica-Bold').fontSize(14).text(`Détail : ${m.libelle} (${nombre(m.nombre)})`, g + 12, doc.y + 3);
    doc.font('Helvetica').fontSize(9.5).fillColor('#5B6478').text(m.description, g, doc.y + 4, { width: largeur });
    doc.moveDown(0.6);
    const l = r.details[m.cle];
    tableau(
      [{ titre: 'N°', l: 1, droite: true, gras: true }, { titre: 'Date', l: 2.2 }, { titre: 'Matr.', l: 1.2 },
        { titre: 'Ancien ticket', l: 4.2 }, { titre: 'Anc. qté', l: 1.6, droite: true },
        { titre: 'Nouveau ticket', l: 4.2, gras: true }, { titre: 'Qté', l: 1.6, droite: true, gras: true }, { titre: 'Écart', l: 1.4, droite: true, couleur: () => '#B42318' }],
      l.map((x) => [
        x.numero_suivi, `${dateFr(x.date).slice(0, 5)} ${heure(x.date)}`, x.matricule ?? '',
        x.reference_ancienne ? `${x.reference_ancienne} · ${x.lot_ancien ?? '?'}${x.colis_ancien ? ' / ' + x.colis_ancien : ''}` : (m.cle === 'illisible' ? 'QR illisible' : 'aucune étiquette'),
        x.quantite_ancienne != null ? nombre(x.quantite_ancienne) : '',
        `${x.reference} · ${x.lot}`, nombre(x.quantite), x.ecart != null ? signe(x.ecart) : '',
      ]),
      { taille: 7.5 }
    );
  }

  // pied de page : numéro de page
  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // le pied de page sous la marge ne crée pas de nouvelle page
    doc.font('Helvetica').fontSize(8).fillColor('#8A93A6')
      .text(`Kab-lem Tunisia · Correction des tickets · ${periodeTexte(r)} · page ${i + 1} / ${pages.count}`, g, doc.page.height - 30, { width: largeur, align: 'center', lineBreak: false });
  }
  doc.end();
}

// ---------- Excel ----------
function excelRapport(r) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Kab-lem Tunisia';
  const entete = (ws, ligne) => {
    ws.getRow(ligne).eachCell((c) => {
      c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D2150' } };
      c.alignment = { vertical: 'middle' };
    });
  };
  const titre = (ws, texte) => {
    const l = ws.addRow([texte]);
    l.font = { bold: true, size: 12, color: { argb: 'FF0D2150' } };
  };

  const s = wb.addWorksheet('Synthèse');
  s.columns = [{ width: 34 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 60 }];
  s.addRow(['Rapport de correction des tickets']).font = { bold: true, size: 16, color: { argb: 'FF0D2150' } };
  s.addRow([`Magasin Kab-lem Tunisia · ${periodeTexte(r)} · édité le ${dateFr(r.edite_le)} à ${heure(r.edite_le)}`]);
  s.addRow([resume(r)]);
  s.getRow(s.rowCount).alignment = { wrapText: true };
  s.mergeCells(s.rowCount, 1, s.rowCount, 6);
  s.getRow(s.rowCount).height = 60;
  s.addRow([]);
  titre(s, 'Chiffres clés');
  for (const [t, v, p] of [['Produits contrôlés', r.total, null], ['Tickets conformes', r.conformes, r.taux_conformes], ['Anomalies corrigées', r.anomalies, r.taux_anomalies], ['Nouveaux tickets imprimés', r.tickets_imprimes, null],
    ['Tickets collés sur plusieurs produits', r.doublons.tickets, null], ['Produits avec une quantité fausse', r.quantites.produits, null], ['Écart de quantité en plus (pièces)', r.quantites.en_plus, null], ['Écart de quantité en moins (pièces)', r.quantites.en_moins, null]]) {
    s.addRow([t, v, p != null ? pct(p) : '']);
  }
  s.addRow([]);
  titre(s, 'Anomalies par motif');
  s.addRow(['Motif', 'Nombre', '% des produits', '% des anomalies', '', 'Explication']);
  entete(s, s.rowCount);
  for (const m of r.motifs) s.addRow([m.libelle, m.nombre, pct(m.pourcentage), pct(m.part_anomalies), '', m.description]);
  if (r.familles.length) {
    s.addRow([]);
    titre(s, 'Par famille');
    s.addRow(['Famille', 'Contrôlés', 'Conformes', 'Anomalies', "Taux d'anomalie"]);
    entete(s, s.rowCount);
    for (const f of r.familles) s.addRow([f.libelle, f.total, f.conformes, f.anomalies, pct(f.taux)]);
  }
  if (r.references.length) {
    s.addRow([]);
    titre(s, "Références avec le plus d'anomalies");
    s.addRow(['Référence', 'Famille', 'Contrôlés', 'Anomalies', 'Taux', 'Motifs']);
    entete(s, s.rowCount);
    for (const x of r.references) {
      s.addRow([x.reference, FAMILLES[x.famille] ?? x.famille, x.total, x.anomalies, pct(x.taux),
        Object.entries(x.motifs).map(([k, n]) => `${MOTIFS.find((m) => m.cle === k)?.libelle ?? k} ${n}`).join(', ')]);
    }
  }
  if (r.doublons.groupes.length) {
    s.addRow([]);
    titre(s, 'Tickets collés sur plusieurs produits');
    s.addRow(['Référence', 'Lot', 'Colis', 'Produits avec ce ticket']);
    entete(s, s.rowCount);
    for (const d of r.doublons.groupes) s.addRow([d.reference, d.lot, d.colis, d.produits]);
  }
  s.addRow([]);
  titre(s, 'Avancement par jour');
  s.addRow(['Jour', 'Contrôlés', 'Anomalies', 'Taux']);
  entete(s, s.rowCount);
  for (const j of r.jours) s.addRow([dateFr(j.date), j.total, j.anomalies, pct(j.taux)]);
  s.addRow([]);
  titre(s, 'Par personne');
  s.addRow(['Matricule', 'Contrôlés', 'Anomalies trouvées', 'Taux']);
  entete(s, s.rowCount);
  for (const e of r.equipe) s.addRow([e.matricule, e.total, e.anomalies, pct(e.taux)]);

  // une feuille par motif (les preuves), puis toutes les anomalies ensemble
  const colonnes = [
    { header: 'N° de suivi', key: 'numero_suivi', width: 11 }, { header: 'Date', key: 'date', width: 12 }, { header: 'Heure', key: 'heure', width: 8 },
    { header: 'Matricule', key: 'matricule', width: 11 }, { header: 'Motif', key: 'motif', width: 18 },
    { header: 'Ancienne référence', key: 'reference_ancienne', width: 24 }, { header: 'Ancien lot', key: 'lot_ancien', width: 13 },
    { header: 'Ancien colis', key: 'colis_ancien', width: 11 }, { header: 'Ancienne quantité', key: 'quantite_ancienne', width: 15 },
    { header: 'Nouvelle référence', key: 'reference', width: 24 }, { header: 'Nouveau lot', key: 'lot', width: 15 }, { header: 'Nouveau colis', key: 'colis', width: 12 },
    { header: 'Nouvelle quantité', key: 'quantite', width: 15 }, { header: 'Écart', key: 'ecart', width: 10 }, { header: 'Famille', key: 'famille', width: 12 },
    { header: 'QR scanné (illisible)', key: 'qr_ancien', width: 30 },
  ];
  const ligneExcel = (m, x) => ({
    ...x, date: dateFr(x.date), heure: heure(x.date), motif: m.libelle, famille: FAMILLES[x.famille] ?? x.famille,
  });
  const feuille = (nom, liste) => {
    const ws = wb.addWorksheet(nom.slice(0, 31));
    ws.columns = colonnes;
    entete(ws, 1);
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const [m, x] of liste) ws.addRow(ligneExcel(m, x));
    ws.autoFilter = { from: 'A1', to: { row: 1, column: colonnes.length } };
  };
  const toutes = [];
  for (const m of r.motifs.filter((x) => x.nombre)) {
    const liste = r.details[m.cle].map((x) => [m, x]);
    toutes.push(...liste);
    feuille(m.libelle, liste);
  }
  feuille('Toutes les anomalies', toutes.sort((a, b) => (a[1].numero_suivi ?? 0) - (b[1].numero_suivi ?? 0)));
  return wb;
}

module.exports = { construireRapport, pdfRapport, excelRapport, MOTIFS, periodeTexte };
