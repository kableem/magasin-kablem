// Rapport de la correction des tickets pour la direction (décision du 2026-12-17) : ce qui a été contrôlé, les
// anomalies trouvées, classées par motif (doublon, quantité fausse, référence fausse, ticket incomplet, QR illisible,
// sans étiquette), par famille, par référence, par jour et par personne, avec le détail de chaque correction.
// Les mêmes chiffres en JSON (page web), en PDF (A4) et en Excel.
const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');
const { lireTicket } = require('./ticket');
const { BLEU_NUIT, ROUGE, VERT, dateExcel, ecrireTableau, feuilleTableau, miseEnPage, bandeau, argb } = require('./excel-mise-en-forme');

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

async function construireRapport(connexion, { du, au } = {}, { produits = false } = {}) {
  const conditions = [];
  const valeurs = [];
  if (DATE.test(String(du ?? ''))) { conditions.push('c.date_scan >= ?'); valeurs.push(`${du} 00:00:00`); }
  if (DATE.test(String(au ?? ''))) { conditions.push('c.date_scan <= ?'); valeurs.push(`${au} 23:59:59`); }
  const [brutes] = await connexion.query(
    `SELECT c.id, c.type, c.motif, c.reference, c.famille, c.quantite, c.lot, c.colis, c.suffixe, c.numero_suivi,
            c.reference_ancienne, c.quantite_ancienne, c.ticket_ancien, c.ticket, c.qr_ancien,
            DATE_FORMAT(c.date_scan, '%Y-%m-%dT%H:%i:%s') AS date_scan, u.matricule,
            TRIM(CONCAT(COALESCE(u.prenom, ''), ' ', COALESCE(u.nom, ''))) AS nom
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
  const noms = new Map(lignes.map((l) => [l.matricule ?? '—', l.nom || null]));
  const equipe = parCle((l) => l.matricule ?? '—').sort((a, b) => b.total - a.total)
    .map(({ cle, ...x }) => ({ matricule: cle, nom: noms.get(cle) ?? null, conformes: x.total - x.anomalies, ...x }));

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
    // tous les produits contrôlés (Excel seulement : trop long pour la page web)
    ...(produits ? {
      produits: lignes.map((l) => ({
        numero_suivi: l.numero_suivi, date: l.date_scan, matricule: l.matricule, nom: l.nom || null,
        resultat: l.motif_rapport ? MOTIFS.find((m) => m.cle === l.motif_rapport).libelle : 'Conforme', motif: l.motif_rapport,
        reference_ancienne: l.reference_ancienne, quantite_ancienne: l.quantite_ancienne, reference: l.reference, quantite: l.quantite,
        lot: `${l.lot}-${l.suffixe}`, colis: l.colis, famille: FAMILLES[l.famille] ?? l.famille, ecart: l.ecart,
      })),
    } : {}),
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
// Synthèse (chiffres clés, motifs avec barres, familles, références, doublons, jours, personnes), une feuille par
// motif (les preuves), toutes les anomalies, et tous les produits contrôlés (conformes compris).
function excelRapport(r) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Kab-lem Tunisia';
  wb.title = 'Rapport de correction des tickets';
  const ECART = '+#,##0;-#,##0;0';
  const libelleMotif = (k) => MOTIFS.find((m) => m.cle === k)?.libelle ?? k;

  const s = wb.addWorksheet('Synthèse', { properties: { tabColor: { argb: BLEU_NUIT } } });
  const NB = 6;
  [36, 14, 14, 14, 14, 62].forEach((w, i) => { s.getColumn(i + 1).width = w; });
  bandeau(s, 1, NB, 'Rapport de correction des tickets', { taille: 18, hauteur: 36 });
  bandeau(s, 2, NB, `Magasin Kab-lem Tunisia · ${periodeTexte(r)} · édité le ${dateFr(r.edite_le)} à ${heure(r.edite_le)}`, { taille: 11, fond: 'FFE7ECF5', couleur: BLEU_NUIT, hauteur: 22 });
  bandeau(s, 3, NB, resume(r), { taille: 11, fond: null, couleur: 'FF1D2433', hauteur: 48 });
  s.getCell(3, 1).font = { size: 11, color: { argb: 'FF1D2433' } };
  let y = 5;
  const titre = (t) => {
    const c = s.getCell(y, 1);
    c.value = t;
    c.font = { bold: true, size: 13, color: { argb: BLEU_NUIT } };
    s.getRow(y).height = 22;
    y++;
  };
  const bloc = (t, colonnes, lignes) => {
    titre(t);
    const fin = ecrireTableau(s, y, colonnes, lignes);
    const debut = y + 1;
    y = fin + 2;
    return { debut, fin };
  };

  // chiffres clés : quatre cases
  const cases = [
    ['Produits contrôlés', r.total, BLEU_NUIT, null], ['Tickets conformes', r.conformes, VERT, r.taux_conformes],
    ['Anomalies corrigées', r.anomalies, ROUGE, r.taux_anomalies], ['Nouveaux tickets', r.tickets_imprimes, 'FF9A5B00', null],
  ];
  titre('Chiffres clés');
  cases.forEach(([t, v, c, p], i) => {
    const col = i + 1;
    const haut = s.getCell(y, col);
    haut.value = t;
    haut.font = { size: 9, color: { argb: 'FF5B6478' } };
    const bas = s.getCell(y + 1, col);
    bas.value = v;
    bas.numFmt = '#,##0';
    bas.font = { bold: true, size: 18, color: { argb: c } };
    const pc = s.getCell(y + 2, col);
    if (p != null) { pc.value = p / 100; pc.numFmt = '0.0%'; pc.font = { bold: true, color: { argb: c } }; }
    for (const cell of [haut, bas, pc]) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F6FA' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    }
    haut.border = { top: { style: 'thick', color: { argb: c } } };
  });
  s.getRow(y + 1).height = 28;
  y += 4;

  bloc('Autres chiffres', [
    { header: 'Indicateur', key: 't', gras: true }, { header: 'Valeur', key: 'v', numFmt: '#,##0' },
  ], [
    { t: 'Tickets collés sur plusieurs produits', v: r.doublons.tickets }, { t: 'Produits portant un ticket en double', v: r.doublons.produits },
    { t: 'Produits avec une quantité fausse', v: r.quantites.produits },
    { t: 'Écart de quantité en plus (pièces)', v: r.quantites.en_plus }, { t: 'Écart de quantité en moins (pièces)', v: r.quantites.en_moins },
  ]);

  const m = bloc('Anomalies par motif de correction', [
    { header: 'Motif', key: 'libelle', gras: true, couleur: (v, x) => argb(x.couleur) }, { header: 'Nombre', key: 'nombre', numFmt: '#,##0', gras: true },
    { header: '% des produits', key: 'p', numFmt: '0.0%' }, { header: '% des anomalies', key: 'pa', numFmt: '0.0%' }, { header: '', key: 'vide' },
    { header: 'Explication', key: 'description', retour: true },
  ], r.motifs.map((x) => ({ ...x, p: x.pourcentage / 100, pa: x.part_anomalies / 100 })));
  s.addConditionalFormatting({ ref: `B${m.debut}:B${m.fin}`, rules: [{ type: 'dataBar', cfvo: [{ type: 'num', value: 0 }, { type: 'max' }], color: { argb: 'FFB42318' } }] });

  if (r.familles.length) {
    bloc('Par famille de produit', [
      { header: 'Famille', key: 'libelle', gras: true }, { header: 'Contrôlés', key: 'total', numFmt: '#,##0' }, { header: 'Conformes', key: 'conformes', numFmt: '#,##0', couleur: () => VERT },
      { header: 'Anomalies', key: 'anomalies', numFmt: '#,##0', couleur: () => ROUGE }, { header: "Taux d'anomalie", key: 't', numFmt: '0.0%' },
    ], r.familles.map((f) => ({ ...f, t: f.taux / 100 })));
  }
  if (r.references.length) {
    bloc("Références avec le plus d'anomalies", [
      { header: 'Référence', key: 'reference', gras: true }, { header: 'Famille', key: 'f' }, { header: 'Contrôlés', key: 'total', numFmt: '#,##0' },
      { header: 'Anomalies', key: 'anomalies', numFmt: '#,##0', couleur: () => ROUGE }, { header: 'Taux', key: 't', numFmt: '0.0%' }, { header: 'Motifs', key: 'm', retour: true },
    ], r.references.map((x) => ({ ...x, f: FAMILLES[x.famille] ?? x.famille, t: x.taux / 100, m: Object.entries(x.motifs).map(([k, n]) => `${libelleMotif(k)} ${n}`).join(', ') })));
  }
  if (r.doublons.groupes.length) {
    bloc('Tickets collés sur plusieurs produits', [
      { header: 'Référence', key: 'reference', gras: true }, { header: 'Lot', key: 'lot' }, { header: 'Colis', key: 'colis' },
      { header: 'Produits avec ce ticket', key: 'produits', numFmt: '#,##0', couleur: () => ROUGE },
    ], r.doublons.groupes);
  }
  if (r.jours.length) {
    bloc('Avancement par jour', [
      { header: 'Jour', key: 'j', numFmt: 'dd/mm/yyyy', gras: true }, { header: 'Contrôlés', key: 'total', numFmt: '#,##0' },
      { header: 'Anomalies', key: 'anomalies', numFmt: '#,##0', couleur: () => ROUGE }, { header: 'Taux', key: 't', numFmt: '0.0%' },
    ], r.jours.map((j) => ({ ...j, j: dateExcel(j.date), t: j.taux / 100 })));
  }
  if (r.equipe.length) {
    bloc('Par personne (le détail est dans le Journal)', [
      { header: 'Matricule', key: 'matricule', gras: true }, { header: 'Contrôlés', key: 'total', numFmt: '#,##0' }, { header: 'Conformes', key: 'conformes', numFmt: '#,##0', couleur: () => VERT },
      { header: 'Anomalies trouvées', key: 'anomalies', numFmt: '#,##0', couleur: () => ROUGE }, { header: 'Taux', key: 't', numFmt: '0.0%' }, { header: 'Nom', key: 'nom' },
    ], r.equipe.map((e) => ({ ...e, t: e.taux / 100 })));
  }
  miseEnPage(s);
  s.pageSetup.orientation = 'portrait';

  // une feuille par motif (les preuves), puis toutes les anomalies ensemble
  const colonnes = [
    { header: 'N° de suivi', key: 'numero_suivi', width: 10, gras: true }, { header: 'Date et heure', key: 'date', width: 17, numFmt: 'dd/mm/yyyy hh:mm' },
    { header: 'Matricule', key: 'matricule', width: 11 }, { header: 'Motif', key: 'motif', width: 18, couleur: (v, x) => x.couleur },
    { header: 'Ancienne référence', key: 'reference_ancienne', width: 22 }, { header: 'Ancien lot', key: 'lot_ancien', width: 13 },
    { header: 'Ancien colis', key: 'colis_ancien', width: 10 }, { header: 'Ancienne quantité', key: 'quantite_ancienne', width: 12, numFmt: '#,##0' },
    { header: 'Nouvelle référence', key: 'reference', width: 22, gras: true }, { header: 'Nouveau lot', key: 'lot', width: 14, gras: true }, { header: 'Nouveau colis', key: 'colis', width: 10 },
    { header: 'Nouvelle quantité', key: 'quantite', width: 12, numFmt: '#,##0', gras: true }, { header: 'Écart', key: 'ecart', width: 9, numFmt: ECART, couleur: (v) => (v < 0 ? ROUGE : v > 0 ? VERT : null) },
    { header: 'Famille', key: 'famille', width: 12 }, { header: 'QR scanné (illisible)', key: 'qr_ancien', width: 28 },
  ];
  const ligneExcel = (mo, x) => ({ ...x, date: dateExcel(x.date), motif: mo.libelle, couleur: argb(mo.couleur), famille: FAMILLES[x.famille] ?? x.famille });
  const toutes = [];
  for (const mo of r.motifs.filter((x) => x.nombre)) {
    const liste = r.details[mo.cle].map((x) => ligneExcel(mo, x));
    toutes.push(...liste);
    feuilleTableau(wb.addWorksheet(mo.libelle.slice(0, 31), { properties: { tabColor: { argb: argb(mo.couleur) } } }), colonnes, liste);
  }
  feuilleTableau(wb.addWorksheet('Toutes les anomalies', { properties: { tabColor: { argb: ROUGE } } }), colonnes, toutes.sort((a, b) => (a.numero_suivi ?? 0) - (b.numero_suivi ?? 0)));

  // tous les produits contrôlés, conformes compris
  if (r.produits) {
    feuilleTableau(wb.addWorksheet('Tous les produits', { properties: { tabColor: { argb: VERT } } }), [
      { header: 'Date et heure', key: 'date', width: 17, numFmt: 'dd/mm/yyyy hh:mm' }, { header: 'Matricule', key: 'matricule', width: 11 }, { header: 'Nom', key: 'nom', width: 22 },
      { header: 'Résultat', key: 'resultat', width: 18, gras: true, couleur: (v, x) => (x.motif ? ROUGE : VERT) }, { header: 'N° de suivi', key: 'numero_suivi', width: 10 },
      { header: 'Ancienne référence', key: 'reference_ancienne', width: 22 }, { header: 'Ancienne quantité', key: 'quantite_ancienne', width: 12, numFmt: '#,##0' },
      { header: 'Référence', key: 'reference', width: 22, gras: true }, { header: 'Quantité', key: 'quantite', width: 11, numFmt: '#,##0' },
      { header: 'Lot', key: 'lot', width: 14 }, { header: 'Colis', key: 'colis', width: 8 }, { header: 'Famille', key: 'famille', width: 12 },
      { header: 'Écart', key: 'ecart', width: 9, numFmt: ECART, couleur: (v) => (v < 0 ? ROUGE : v > 0 ? VERT : null) },
    ], r.produits.map((x) => ({ ...x, date: dateExcel(x.date) })));
  }
  return wb;
}

module.exports = { construireRapport, pdfRapport, excelRapport, MOTIFS, motifDe, periodeTexte };
