// Journal de la correction des tickets (2026-12-19) : ce que chaque matricule a fait et ses chiffres.
// Par personne : produits contrôlés, tickets bons, corrections par motif, nouveaux tickets, jours de travail,
// premier et dernier scan, temps actif et rythme (produits par heure). Par jour et par personne. Et l'activité
// détaillée (chaque produit scanné). En JSON (page web) et en Excel.
const ExcelJS = require('exceljs');
const { MOTIFS, motifDe } = require('./rapport-corrections');
const { BLEU_NUIT, ROUGE, VERT, dateExcel, feuilleTableau, bandeau } = require('./excel-mise-en-forme');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PAUSE_MINUTES = 15; // plus de 15 minutes entre deux scans : une pause, pas compté dans le temps actif
const MAX_ACTIVITE = 5000; // lignes d'activité renvoyées au plus (la plus récente d'abord)
const FAMILLES = { bobine: 'Bobine', cosse: 'Cosse', connecteur: 'Connecteur' };
const CAS = {
  bon: 'Ticket bon', quantite: 'Quantité corrigée', doublon: 'Doublon', reference: 'Référence corrigée',
  incomplet: 'Ticket incomplet', illisible: 'QR illisible', sans_etiquette: 'Sans étiquette',
};

const pourcent = (n, total) => (total ? Math.round((1000 * n) / total) / 10 : 0);
const ms = (iso) => Date.parse(`${iso}Z`);

// temps actif (minutes) d'une liste de scans du même jour, triés : les écarts de plus de PAUSE_MINUTES ne comptent pas
function tempsActif(dates) {
  let total = 0;
  for (let i = 1; i < dates.length; i++) {
    const ecart = (ms(dates[i]) - ms(dates[i - 1])) / 60000;
    if (ecart <= PAUSE_MINUTES) total += ecart;
  }
  return Math.round(total);
}
const rythme = (produits, minutes) => (minutes >= 10 ? Math.round((produits * 600) / minutes) / 10 : null);

function statistiques(lignes) {
  const parMotif = Object.fromEntries(MOTIFS.map((m) => [m.cle, 0]));
  let bons = 0;
  for (const l of lignes) {
    if (l.motif_rapport) parMotif[l.motif_rapport]++;
    else bons++;
  }
  const corrections = lignes.length - bons;
  return { total: lignes.length, bons, corrections, taux_corrections: pourcent(corrections, lignes.length), motifs: parMotif };
}

async function construireJournal(connexion, { du, au, matricule } = {}) {
  const conditions = [];
  const valeurs = [];
  if (DATE.test(String(du ?? ''))) { conditions.push('c.date_scan >= ?'); valeurs.push(`${du} 00:00:00`); }
  if (DATE.test(String(au ?? ''))) { conditions.push('c.date_scan <= ?'); valeurs.push(`${au} 23:59:59`); }
  const [brutes] = await connexion.query(
    `SELECT c.id, c.type, c.motif, c.reference, c.famille, c.quantite, c.lot, c.colis, c.suffixe, c.numero_suivi,
            c.reference_ancienne, c.quantite_ancienne, c.qr_ancien, c.nb_impressions,
            DATE_FORMAT(c.date_scan, '%Y-%m-%dT%H:%i:%s') AS date_scan,
            u.matricule, TRIM(CONCAT(COALESCE(u.prenom, ''), ' ', COALESCE(u.nom, ''))) AS nom
     FROM corrections_tickets c LEFT JOIN utilisateurs u ON u.id = c.utilisateur_id
     ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
     ORDER BY c.date_scan, c.id`,
    valeurs
  );
  const lignes = brutes.map((l) => ({ ...l, matricule: l.matricule ?? '—', motif_rapport: motifDe(l) }));

  // par personne et par jour
  const groupes = new Map();
  for (const l of lignes) {
    const cle = `${l.matricule}|${l.date_scan.slice(0, 10)}`;
    if (!groupes.has(cle)) groupes.set(cle, []);
    groupes.get(cle).push(l);
  }
  const parJour = [...groupes.values()].map((g) => {
    const minutes = tempsActif(g.map((l) => l.date_scan));
    return {
      date: g[0].date_scan.slice(0, 10), matricule: g[0].matricule, nom: g[0].nom || null, ...statistiques(g),
      debut: g[0].date_scan, fin: g.at(-1).date_scan, temps_actif: minutes, rythme: rythme(g.length, minutes),
    };
  }).sort((a, b) => b.date.localeCompare(a.date) || b.total - a.total);

  const parPersonne = new Map();
  for (const l of lignes) {
    if (!parPersonne.has(l.matricule)) parPersonne.set(l.matricule, []);
    parPersonne.get(l.matricule).push(l);
  }
  const personnes = [...parPersonne.entries()].map(([m, g]) => {
    const jours = parJour.filter((j) => j.matricule === m);
    const minutes = jours.reduce((s, j) => s + j.temps_actif, 0);
    return {
      matricule: m, nom: g[0].nom || null, ...statistiques(g),
      nouveaux_tickets: g.filter((l) => l.motif_rapport).length,
      jours: jours.length, moyenne_par_jour: jours.length ? Math.round(g.length / jours.length) : 0,
      premier: g[0].date_scan, dernier: g.at(-1).date_scan, temps_actif: minutes, rythme: rythme(g.length, minutes),
    };
  }).sort((a, b) => b.total - a.total || a.matricule.localeCompare(b.matricule));

  const choisi = matricule ? String(matricule) : null;
  const pour = choisi ? lignes.filter((l) => l.matricule === choisi) : lignes;
  const activite = pour.slice(-MAX_ACTIVITE).reverse().map((l) => ({
    id: l.id, date: l.date_scan, matricule: l.matricule, nom: l.nom || null,
    cas: l.motif_rapport ?? 'bon', libelle: CAS[l.motif_rapport ?? 'bon'],
    reference_ancienne: l.reference_ancienne, quantite_ancienne: l.quantite_ancienne, qr_ancien: l.qr_ancien,
    reference: l.reference, quantite: l.quantite, lot: `${l.lot}-${l.suffixe}`, colis: l.colis, famille: l.famille,
    numero_suivi: l.numero_suivi, imprime: l.type === 'bon' ? null : l.nb_impressions > 0,
  }));

  return {
    edite_le: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19),
    periode: { du: DATE.test(String(du ?? '')) ? du : null, au: DATE.test(String(au ?? '')) ? au : null },
    matricule: choisi,
    pause_minutes: PAUSE_MINUTES,
    motifs: MOTIFS.map(({ cle, libelle, couleur }) => ({ cle, libelle, couleur })),
    totaux: { ...statistiques(lignes), personnes: personnes.length, jours: new Set(lignes.map((l) => l.date_scan.slice(0, 10))).size },
    personnes,
    par_jour: choisi ? parJour.filter((j) => j.matricule === choisi) : parJour,
    activite,
    activite_complete: pour.length <= MAX_ACTIVITE,
  };
}

// ---------- Excel ----------
const duree = (min) => (min == null ? '' : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`);
const dateFr = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
const periodeTexte = (j) => (j.periode.du || j.periode.au ? `du ${dateFr(j.periode.du) || '…'} au ${dateFr(j.periode.au) || '…'}` : 'toute la période');

function excelJournal(j) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Kab-lem Tunisia';
  const motifs = MOTIFS.map((m) => ({ header: m.libelle, key: `m_${m.cle}`, width: 12, numFmt: '#,##0;-#,##0;""' }));
  const stats = (x) => Object.fromEntries(MOTIFS.map((m) => [`m_${m.cle}`, x.motifs[m.cle]]));

  // 1. par personne
  const p = wb.addWorksheet('Par personne');
  const colonnesP = [
    { header: 'Matricule', key: 'matricule', width: 12, gras: true }, { header: 'Nom', key: 'nom', width: 24 },
    { header: 'Produits contrôlés', key: 'total', width: 12, numFmt: '#,##0', gras: true }, { header: 'Tickets bons', key: 'bons', width: 11, numFmt: '#,##0', couleur: () => VERT },
    { header: 'Corrections', key: 'corrections', width: 13, numFmt: '#,##0', couleur: () => ROUGE }, { header: '% corrections', key: 'taux', width: 13, numFmt: '0.0%' },
    ...motifs,
    { header: 'Jours de travail', key: 'jours', width: 10 }, { header: 'Moyenne par jour', key: 'moyenne_par_jour', width: 11, numFmt: '#,##0' },
    { header: 'Temps actif', key: 'temps', width: 11 }, { header: 'Produits par heure', key: 'rythme', width: 11, numFmt: '0.0' },
    { header: 'Premier scan', key: 'premier', width: 17, numFmt: 'dd/mm/yyyy hh:mm' }, { header: 'Dernier scan', key: 'dernier', width: 17, numFmt: 'dd/mm/yyyy hh:mm' },
  ];
  feuilleTableau(p, colonnesP, j.personnes.map((x) => ({
    ...x, ...stats(x), taux: x.taux_corrections / 100, temps: duree(x.temps_actif), premier: dateExcel(x.premier), dernier: dateExcel(x.dernier),
  })), { ligneEntete: 4 });
  bandeau(p, 1, colonnesP.length, 'Journal de la correction des tickets : ce que chaque matricule a fait');
  bandeau(p, 2, colonnesP.length, `Magasin Kab-lem Tunisia · ${periodeTexte(j)} · édité le ${dateFr(j.edite_le)} à ${j.edite_le.slice(11, 16)}`, { taille: 11, fond: null, couleur: BLEU_NUIT, hauteur: 20 });
  bandeau(p, 3, colonnesP.length, `Temps actif : temps entre deux scans du même jour ; un arrêt de plus de ${j.pause_minutes} minutes (pause) ne compte pas. Produits par heure = produits contrôlés ÷ temps actif.`, { taille: 10, fond: null, couleur: 'FF5B6478', hauteur: 30, italique: true });
  const t = p.getRow(5 + j.personnes.length);
  const totaux = { matricule: 'Total', total: j.totaux.total, bons: j.totaux.bons, corrections: j.totaux.corrections, taux: j.totaux.taux_corrections / 100, ...stats(j.totaux) };
  colonnesP.forEach((c, i) => {
    const cell = t.getCell(i + 1);
    cell.value = totaux[c.key] ?? null;
    if (c.numFmt) cell.numFmt = c.numFmt;
    cell.font = { bold: true };
    cell.border = { top: { style: 'medium', color: { argb: BLEU_NUIT } } };
  });
  if (j.personnes.length) {
    p.addConditionalFormatting({ ref: `C5:C${4 + j.personnes.length}`, rules: [{ type: 'dataBar', cfvo: [{ type: 'min' }, { type: 'max' }], color: { argb: 'FF1A5BB5' } }] });
  }

  // 2. par jour et par personne
  feuilleTableau(wb.addWorksheet('Par jour'), [
    { header: 'Jour', key: 'jour', width: 12, numFmt: 'dd/mm/yyyy' }, { header: 'Matricule', key: 'matricule', width: 12, gras: true }, { header: 'Nom', key: 'nom', width: 24 },
    { header: 'Produits contrôlés', key: 'total', width: 12, numFmt: '#,##0', gras: true }, { header: 'Tickets bons', key: 'bons', width: 11, numFmt: '#,##0', couleur: () => VERT },
    { header: 'Corrections', key: 'corrections', width: 12, numFmt: '#,##0', couleur: () => ROUGE }, ...motifs,
    { header: 'Début', key: 'debut', width: 8 }, { header: 'Fin', key: 'fin', width: 8 },
    { header: 'Temps actif', key: 'temps', width: 11 }, { header: 'Produits par heure', key: 'rythme', width: 11, numFmt: '0.0' },
  ], j.par_jour.map((x) => ({ ...x, ...stats(x), jour: dateExcel(x.date), debut: x.debut.slice(11, 16), fin: x.fin.slice(11, 16), temps: duree(x.temps_actif) })));

  // 3. chaque produit scanné
  feuilleTableau(wb.addWorksheet('Activité'), [
    { header: 'Date et heure', key: 'date', width: 17, numFmt: 'dd/mm/yyyy hh:mm' }, { header: 'Matricule', key: 'matricule', width: 12, gras: true }, { header: 'Nom', key: 'nom', width: 22 },
    { header: 'Cas', key: 'libelle', width: 18, couleur: (v, x) => (x.cas === 'bon' ? VERT : ROUGE) }, { header: 'N° de suivi', key: 'numero_suivi', width: 10 },
    { header: 'Ancienne référence', key: 'reference_ancienne', width: 22 }, { header: 'Ancienne quantité', key: 'quantite_ancienne', width: 12, numFmt: '#,##0' },
    { header: 'Référence', key: 'reference', width: 22, gras: true }, { header: 'Quantité', key: 'quantite', width: 11, numFmt: '#,##0' },
    { header: 'Lot', key: 'lot', width: 14 }, { header: 'Colis', key: 'colis', width: 8 }, { header: 'Famille', key: 'famille', width: 12 },
    { header: 'Ticket imprimé', key: 'imprime', width: 10 },
  ], j.activite.map((x) => ({ ...x, date: dateExcel(x.date), famille: FAMILLES[x.famille] ?? x.famille, imprime: x.imprime == null ? '' : x.imprime ? 'oui' : 'non' })));
  return wb;
}

module.exports = { construireJournal, excelJournal, tempsActif, PAUSE_MINUTES };
