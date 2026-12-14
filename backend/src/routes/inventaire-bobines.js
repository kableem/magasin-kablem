// Inventaire des bobines (migration 054, décision du 2026-12-10) : rôle « inventaire » et administrateur.
// Le compteur scanne sur le mobile l'étiquette d'un emplacement, puis le ticket vert de chaque bobine, et « Terminer » :
// les bobines comptées sont notées dans une seule liste continue (table inventaire_bobines). Le stock de
// l'application ne change pas. Tout ce que dit le QR est gardé (référence, quantité, colis, lot, suffixe) ; un QR que
// l'application ne comprend pas est gardé tel quel. Les doublons (même ticket compté deux fois) sont acceptés et
// signalés (on décidera plus tard quoi en faire).
// Ticket blanc (migration 055) : pour chaque bobine, après le ticket vert, le code-barres de la référence (« P… ») et
// celui de la quantité (« Q… ») du ticket blanc du fournisseur. Le ticket blanc est la source : sa référence et sa
// quantité corrigent le ticket vert, et le web imprime un nouveau ticket vert (un par un, 115 × 75 mm comme les
// étiquettes de cartons) dont le QR garde le format du fournisseur : « référence;quantité;colis;lot;suffixe ».
//
// Mobile  /api/mobile/inventaire-bobines
//   GET  /emplacements/:code                 l'emplacement et ce qui y est déjà compté
//   POST /lire { qr }                        ce que dit le QR, et où ce ticket est déjà compté
//   POST /emplacements/:code { envoi, bobines: [{ qr, reference_blanc, quantite_blanc }] }  « Terminer »
// Web     /api/inventaire-bobines
//   GET  /                                   toutes les lignes (taille du catalogue, doublons)
//   GET  /excel                              le fichier Excel (lignes et totaux par référence)
//   DELETE /:id                              retire une ligne comptée par erreur
//   GET  /:id/ticket                         PDF du nouveau ticket vert (référence et quantité du ticket blanc)
const express = require('express');
const ExcelJS = require('exceljs');
const db = require('../db');
const R = require('../rangement');
const { capaciteTampon } = require('../parametres');
const { lireTicket, lireEmplacement } = require('../ticket');
const { pdfTicketVert } = require('../etiquettes');
const { normaliserReference, tailleDeBobine } = require('../articles');
const { nomEmplacement } = require('../plan');

const refus = (status, message) => Object.assign(new Error(message), { status });
const MAX_QRS = 300;

async function codeValide(connexion, brut) {
  const code = lireEmplacement(brut);
  if (!code || !R.emplacementValide(code, await capaciteTampon(connexion))) throw refus(400, `« ${String(brut).slice(0, 30)} » n'est pas un emplacement du magasin.`);
  return code;
}

// Tout ce que dit le QR du ticket vert ; lisible = false si l'application ne le comprend pas
function lireQr(qr) {
  const t = lireTicket(qr);
  if (!t) return { qr, lisible: false, reference: null, confection: null, colis: null, lot: null, suffixe: null, ticket: null };
  return {
    qr, lisible: true, reference: normaliserReference(t.reference), confection: t.cle ? t.confection : t.quantite,
    colis: t.colis, lot: t.lot, suffixe: t.suffixe, ticket: t.cle ?? null,
  };
}

// Code-barres de la référence du ticket blanc (étiquette Odette : « P » + code Kablem). Le code du ticket vert tel quel
// est aussi accepté. Renvoie le code Kablem, ou null.
function lireReferenceBlanche(brut, referenceVerte = null) {
  const s = normaliserReference(String(brut ?? '').trim());
  if (!s) return null;
  if (referenceVerte && s === normaliserReference(referenceVerte)) return s;
  const sansP = s.startsWith('P') && s.length > 1 ? s.slice(1).trim() : s;
  return sansP.slice(0, 50) || null;
}

// Code-barres de la quantité du ticket blanc : « Q1782 » ou « 1782 »
function lireQuantiteBlanche(v) {
  const m = /^Q?\s*0*(\d{1,7})$/i.exec(String(v ?? '').trim());
  const n = m ? Number(m[1]) : 0;
  return n > 0 ? n : null;
}

const lotComplet = (l) => (l.lot ? `${l.lot}${l.suffixe ? '-' + l.suffixe : ''}` : null);

// ---------- Mobile ----------
const mobile = express.Router();

mobile.get('/emplacements/:code', async (req, res, next) => {
  try {
    const code = await codeValide(db, req.params.code);
    const [[n]] = await db.query('SELECT COUNT(*) AS bobines, MAX(date_scan) AS dernier FROM inventaire_bobines WHERE emplacement = ?', [code]);
    res.json({ code, nom: nomEmplacement(code), deja_comptees: Number(n.bobines), type: R.typeEmplacement(code) });
  } catch (err) { next(err); }
});

mobile.post('/lire', async (req, res, next) => {
  try {
    const qr = String(req.body?.qr ?? '').trim().slice(0, 500);
    if (!qr) throw refus(400, 'QR vide');
    const lu = lireQr(qr);
    const [deja] = lu.ticket
      ? await db.query(
        `SELECT i.emplacement, u.matricule FROM inventaire_bobines i LEFT JOIN utilisateurs u ON u.id = i.utilisateur_id
         WHERE i.ticket = ? ORDER BY i.id DESC LIMIT 3`, [lu.ticket])
      : [[]];
    res.json({ ...lu, lot_complet: lotComplet(lu), deja: deja.map((d) => ({ nom: nomEmplacement(d.emplacement), matricule: d.matricule })) });
  } catch (err) { next(err); }
});

mobile.post('/emplacements/:code', async (req, res, next) => {
  const connexion = await db.getConnection();
  try {
    await connexion.beginTransaction();
    const code = await codeValide(connexion, req.params.code);
    const envoi = String(req.body?.envoi ?? '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(envoi)) throw refus(400, "Identifiant de l'envoi manquant");
    const brut = Array.isArray(req.body?.bobines) ? req.body.bobines : [];
    if (!brut.length) throw refus(400, 'Aucune bobine scannée');
    // chaque bobine : ticket vert, puis référence et quantité du ticket blanc (obligatoires)
    const bobines = brut.map((b, i) => {
      const qr = String(b?.qr ?? '').trim().slice(0, 500);
      if (!qr) throw refus(400, `Bobine n° ${i + 1} : ticket vert manquant.`);
      const l = lireQr(qr);
      const referenceBlanc = lireReferenceBlanche(b.reference_blanc, l.reference);
      const quantiteBlanc = lireQuantiteBlanche(b.quantite_blanc);
      if (!referenceBlanc || !quantiteBlanc) throw refus(400, `Bobine n° ${i + 1} (${l.reference ?? 'QR non lu'}) : scannez la référence et la quantité du ticket blanc.`);
      return { ...l, reference_blanc: referenceBlanc, quantite_blanc: quantiteBlanc };
    });
        if (bobines.length > MAX_QRS) throw refus(400, `${MAX_QRS} bobines au maximum par emplacement`);
    const [[deja]] = await connexion.query('SELECT COUNT(*) AS n FROM inventaire_bobines WHERE envoi = ? FOR UPDATE', [envoi]);
    if (Number(deja.n)) {
      await connexion.commit();
      return res.json({ code, total: Number(deja.n), rejoue: true, message: `${nomEmplacement(code)} : ${deja.n} bobine(s) déjà notée(s).` });
    }
    for (const l of bobines) {
      await connexion.query(
        `INSERT INTO inventaire_bobines (envoi, emplacement, qr, lisible, reference, confection, colis, lot, suffixe, ticket, reference_blanc, quantite_blanc, utilisateur_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [envoi, code, l.qr, l.lisible, l.reference, l.confection, l.colis, l.lot, l.suffixe, l.ticket, l.reference_blanc, l.quantite_blanc, req.utilisateur.id]
      );
    }
    await connexion.commit();
    const n = bobines.length;
    res.json({ code, total: n, rejoue: false, message: `${nomEmplacement(code)} : ${n} bobine${n > 1 ? 's' : ''} notée${n > 1 ? 's' : ''} dans l'inventaire.` });
  } catch (err) {
    await connexion.rollback();
    next(err);
  } finally {
    connexion.release();
  }
});

// ---------- Web ----------
const web = express.Router();

// Toutes les lignes, avec la taille du catalogue, le compteur et les doublons (même ticket compté plusieurs fois)
async function lignes() {
  const [rows] = await db.query(
    `SELECT i.id, i.emplacement, i.qr, i.lisible, i.reference, i.confection, i.colis, i.lot, i.suffixe, i.ticket,
            i.reference_blanc, i.quantite_blanc, i.nb_impressions, DATE_FORMAT(i.imprime_le, '%Y-%m-%dT%H:%i:%s') AS imprime_le,
            DATE_FORMAT(i.date_scan, '%Y-%m-%dT%H:%i:%s') AS date_scan, u.matricule, a.bobines_par_palette, a.famille,
            (SELECT COUNT(*) FROM inventaire_bobines d WHERE d.ticket = i.ticket) AS fois
     FROM inventaire_bobines i
     LEFT JOIN utilisateurs u ON u.id = i.utilisateur_id
     LEFT JOIN articles_mp a ON a.reference = COALESCE(i.reference_blanc, i.reference)
     ORDER BY i.id DESC`
  );
  return rows.map((r) => ({
    id: r.id, emplacement: r.emplacement, nom_emplacement: nomEmplacement(r.emplacement), qr: r.qr, lisible: !!r.lisible,
    reference: r.reference, confection: r.confection, colis: r.colis, lot: r.lot, suffixe: r.suffixe, lot_complet: lotComplet(r),
    date_scan: r.date_scan, matricule: r.matricule,
    taille: r.famille === 'bobine' ? tailleDeBobine(r.bobines_par_palette) : null,
    au_catalogue: !!r.famille,
    doublon: !!r.ticket && Number(r.fois) > 1,
    // ticket blanc : il fait foi (référence et quantité finales, et ce qui a été corrigé)
    reference_blanc: r.reference_blanc, quantite_blanc: r.quantite_blanc,
    reference_finale: r.reference_blanc ?? r.reference, quantite_finale: r.quantite_blanc ?? r.confection,
    ref_corrigee: !!r.reference_blanc && !!r.reference && r.reference_blanc !== r.reference,
    qte_corrigee: r.quantite_blanc !== null && r.confection !== null && Number(r.quantite_blanc) !== Number(r.confection),
    nb_impressions: Number(r.nb_impressions ?? 0), imprime_le: r.imprime_le,
  }));
}

web.get('/', async (_req, res, next) => {
  try {
    res.json(await lignes());
  } catch (err) { next(err); }
});

// Nouveau ticket vert (PDF 115 × 75 mm) : référence et quantité du ticket blanc, le reste du ticket vert
web.get('/:id/ticket', async (req, res, next) => {
  try {
    const l = (await lignes()).find((x) => x.id === Number(req.params.id));
    if (!l) throw refus(404, "Cette ligne n'existe plus : rafraîchissez la page.");
    if (!l.lisible) throw refus(400, "Le QR du ticket vert n'a pas été lu : impossible de refaire le ticket.");
    if (!l.reference_blanc || !l.quantite_blanc) throw refus(400, "Le ticket blanc n'a pas été scanné pour cette bobine.");
    const qr = `${l.reference_finale};${l.quantite_finale};${l.colis ?? ''};${l.lot ?? ''};${l.suffixe ?? ''}`;
    const corrections = [];
    if (l.ref_corrigee) corrections.push(`réf. ${l.reference} → ${l.reference_finale}`);
    if (l.qte_corrigee) corrections.push(`qté ${l.confection} → ${l.quantite_finale}`);
    await db.query('UPDATE inventaire_bobines SET nb_impressions = nb_impressions + 1, imprime_le = NOW() WHERE id = ?', [l.id]);
    const maintenant = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="ticket-${l.reference_finale}-${l.id}.pdf"`);
    await pdfTicketVert({
      qr, reference: l.reference_finale, quantite: l.quantite_finale, lot: l.lot_complet ?? '', colis: l.colis ?? '',
      date: dateFr(maintenant), emplacement: l.nom_emplacement, corrections,
    }, res);
  } catch (err) { next(err); }
});

web.delete('/:id', async (req, res, next) => {
  try {
    const [r] = await db.query('DELETE FROM inventaire_bobines WHERE id = ?', [Number(req.params.id)]);
    if (!r.affectedRows) throw refus(404, "Cette ligne n'existe plus : rafraîchissez la page.");
    res.json({ message: 'Ligne retirée de l\'inventaire.' });
  } catch (err) { next(err); }
});

const dateFr = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 16)}` : '');

function enTete(feuille, titre, colonnes, sousTitre) {
  feuille.columns = colonnes.map(([, key, width]) => ({ key, width }));
  feuille.mergeCells(1, 1, 1, colonnes.length);
  feuille.getCell('A1').value = titre;
  feuille.getCell('A1').font = { bold: true, size: 15, color: { argb: 'FF06163A' } };
  feuille.mergeCells(2, 1, 2, colonnes.length);
  feuille.getCell('A2').value = sousTitre;
  feuille.getCell('A2').font = { size: 10, color: { argb: 'FF5A6276' } };
  const entete = feuille.getRow(4);
  entete.values = colonnes.map(([t]) => t);
  entete.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  entete.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF06163A' } };
}

web.get('/excel', async (_req, res, next) => {
  try {
    const liste = await lignes();
    const classeur = new ExcelJS.Workbook();
    classeur.creator = 'Magasin Kablem';
    const maintenant = dateFr(new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString());
    const sous = `Magasin Kablem · édité le ${maintenant} · ${liste.length} bobine(s)`;

    // Par référence
    const parRef = new Map();
    for (const l of liste) {
      const cle = l.reference_finale ?? '(QR non lu)';
      const g = parRef.get(cle) ?? { reference: cle, taille: l.taille ?? '', bobines: 0, quantite: 0, emplacements: new Set(), lots: new Set(), doublons: 0, corriges: 0 };
      g.bobines++;
      g.quantite += l.quantite_finale ?? 0;
      if (l.ref_corrigee || l.qte_corrigee) g.corriges++;
      g.emplacements.add(l.nom_emplacement);
      if (l.lot_complet) g.lots.add(l.lot_complet);
      if (l.doublon) g.doublons++;
      parRef.set(cle, g);
    }
    const f1 = classeur.addWorksheet('Par référence', { views: [{ state: 'frozen', ySplit: 4 }] });
    enTete(f1, 'Inventaire des bobines · par référence', [
      ['Référence', 'reference', 26], ['Taille', 'taille', 10], ['Bobines', 'bobines', 10], ['Quantité (ticket blanc)', 'quantite', 18],
      ['Lots', 'lots', 8], ['Emplacements', 'emplacements', 50], ['Doublons', 'doublons', 10], ['Tickets corrigés', 'corriges', 15],
    ], sous);
    for (const g of [...parRef.values()].sort((a, b) => a.reference.localeCompare(b.reference))) {
      f1.addRow({ ...g, emplacements: [...g.emplacements].sort().join(', '), lots: g.lots.size, doublons: g.doublons || '', corriges: g.corriges || '' });
    }

    // Toutes les lignes
    const f2 = classeur.addWorksheet('Bobines comptées', { views: [{ state: 'frozen', ySplit: 4 }] });
    enTete(f2, 'Inventaire des bobines · toutes les lignes', [
      ['Date', 'date', 17], ['Emplacement', 'emplacement', 13], ['Référence', 'reference', 26], ['Lot', 'lot', 15], ['Colis', 'colis', 8],
      ['Quantité', 'confection', 10], ['Réf. ticket blanc', 'reference_blanc', 22], ['Qté ticket blanc', 'quantite_blanc', 14], ['Corrigé', 'corrige', 18], ['Imprimé', 'imprime', 9], ['Taille', 'taille', 10], ['Compteur', 'matricule', 11], ['Doublon', 'doublon', 9], ['QR', 'qr', 60],
    ], sous);
    for (const l of liste) {
      const ligne = f2.addRow({
        date: dateFr(l.date_scan), emplacement: l.nom_emplacement, reference: l.reference ?? '(QR non lu)', lot: l.lot_complet ?? '', colis: l.colis ?? '',
        confection: l.confection ?? '', reference_blanc: l.reference_blanc ?? '', quantite_blanc: l.quantite_blanc ?? '',
        corrige: [l.ref_corrigee && 'référence', l.qte_corrigee && 'quantité'].filter(Boolean).join(' + '), imprime: l.nb_impressions ? 'oui' : '', taille: l.taille ?? '', matricule: l.matricule ?? '', doublon: l.doublon ? 'oui' : '', qr: l.qr,
      });
      if (l.doublon || !l.lisible || l.ref_corrigee || l.qte_corrigee) ligne.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF1DC' } };
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="inventaire-bobines-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    await classeur.xlsx.write(res);
    res.end();
  } catch (err) { next(err); }
});

module.exports = { mobile, web };
