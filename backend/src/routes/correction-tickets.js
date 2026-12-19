// Correction des tickets (migrations 059 et 060, décision du 2026-12-17) : rôle « Correction des tickets » et
// administrateur. But : chaque produit du magasin porte un ticket unique « référence;quantité;colis;lot;suffixe ».
// Le magasinier scanne TOUS les produits, même les bons : un ticket déjà vu sur un autre produit est un DOUBLON.
// Le stock, les emplacements et les dates ne changent pas (le stock sera entré ensuite par le fichier Excel).
//
// Ce qui arrive à un produit :
//   - ticket bon (vu pour la première fois) : gardé tel quel, rien à imprimer ;
//   - quantité fausse (ou écrite au stylo), ticket unique : même lot, nouvelle quantité, ticket réimprimé ;
//   - doublon, référence fausse, ticket incomplet (sans n° de colis ni suffixe) : NOUVEAU LOT Kab-lem 2026 9…
//     (9 chiffres comme les lots du fournisseur : 202690001, 202690002… un seul compteur sur le serveur, jamais remis
//     à zéro, 9 999 lots au plus), n° de colis 1, suffixe 1 ;
//   - sans ticket (pas d'étiquette, QR illisible) : le magasinier tape la référence et la quantité ; nouveau lot.
// Tout ticket à imprimer reçoit un N° de suivi : le magasinier l'écrit au marqueur sur le produit, et le ticket
// imprimé le porte en gros. La référence doit exister dans le catalogue Articles (pour connaître la famille).
//
// Mobile  /api/mobile/correction-tickets
//   GET  /references?q=      références du catalogue Articles (aide à la saisie)
//   POST /lire { qr }        état du ticket scanné : nouveau, doublon, deja_corrige, incomplet, illisible
//   POST /valider { envoi, action: bon | corriger | sans_ticket, qr?, reference?, quantite? }
// Web     /api/correction-tickets
//   GET  /                   tous les produits traités (les plus récents d'abord)
//   GET  /tickets?ids=1,2    PDF des tickets à coller (une page 115 × 75 mm par ticket, N° de suivi en gros)
//   GET  /rapport?du=&au=    rapport pour la direction (anomalies par motif, famille, référence, jour, personne)
//   GET  /rapport/pdf, /rapport/excel   le même rapport en PDF (A4) et en Excel
//   GET  /journal?du=&au=&matricule=   journal : ce que chaque matricule a fait, ses chiffres ; /journal/excel
//   DELETE /  { confirmation: 'EFFACER' }  administrateur : tout effacer (essais) et remettre les compteurs à zéro
//   DELETE /:id              administrateur : annule une validation faite par erreur (le ticket scanné redevient
//                            « nouveau » ; le lot 2026 9… et le N° de suivi donnés ne servent plus jamais)
const express = require('express');
const db = require('../db');
const { lireTicket } = require('../ticket');
const { normaliserReference } = require('../articles');
const { pdfTicketsCorriges } = require('../etiquettes');
const { exigerRole } = require('../middleware/auth');
const { construireRapport, pdfRapport, excelRapport } = require('../rapport-corrections');
const { construireJournal, excelJournal } = require('../journal-tickets');

const LOT_KABLEM_DEBUT = 202690000; // lot Kab-lem = 202690000 + compteur (202690001…), 9 chiffres comme le fournisseur
const LOT_KABLEM_MAX = 9999;
const MINUTES_MEME_PRODUIT = 2; // doublon scanné par la même personne juste avant : « C'est le même produit ? »
const ENVOI = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refus = (status, message, donnees) => Object.assign(new Error(message), { status, donnees });

// même forme que le ticket de l'entreprise : quantité sur 5 chiffres (« F0503;05000;9;202615750;1 »)
const qrTicket = (t) => `${t.reference};${String(t.quantite).padStart(5, '0')};${t.colis};${t.lot};${t.suffixe}`;
const cleTicket = (t) => `${t.reference}|${t.lot}-${t.suffixe}|${Number(t.colis)}`;
const estLotKablem = (lot) => /^20269\d{4}$/.test(String(lot ?? ''));

// Prochaine valeur d'un compteur (dans la transaction : deux téléphones n'ont jamais le même numéro)
async function suivant(connexion, nom) {
  await connexion.query('UPDATE compteurs SET valeur = LAST_INSERT_ID(valeur + 1) WHERE nom = ?', [nom]);
  const [[r]] = await connexion.query('SELECT LAST_INSERT_ID() AS n');
  return Number(r.n);
}

async function familleDe(connexion, reference) {
  const [[a]] = await connexion.query('SELECT reference, famille FROM articles_mp WHERE reference = ?', [reference]);
  return a?.famille ?? null;
}

// État d'un QR scanné. Le même ticket validé au même moment sur deux téléphones : la clé unique du ticket final
// (corrections_tickets.ticket) n'en laisse passer qu'un.
async function etatDuQr(connexion, qr, utilisateurId) {
  const t = lireTicket(qr);
  if (!t) return { etat: 'illisible', ticket: null };
  const ticket = {
    reference: normaliserReference(t.reference), quantite: t.cle ? t.confection : t.quantite,
    colis: t.colis, lot: t.lot, suffixe: t.suffixe, cle: t.cle ? `${normaliserReference(t.reference)}|${t.lot}-${t.suffixe}|${t.colis}` : null,
  };
  const famille = await familleDe(connexion, ticket.reference);
  if (!ticket.cle) return { etat: 'incomplet', ticket, famille };
  const [deja] = await connexion.query(
    `SELECT c.id, c.type, c.qr, c.numero_suivi, c.utilisateur_id, u.matricule,
            DATE_FORMAT(c.date_scan, '%Y-%m-%dT%H:%i:%s') AS date_scan, c.date_scan >= NOW() - INTERVAL ? MINUTE AS recent
     FROM corrections_tickets c LEFT JOIN utilisateurs u ON u.id = c.utilisateur_id
     WHERE c.ticket = ?`,
    [MINUTES_MEME_PRODUIT, ticket.cle]
  );
  const d = deja[0];
  if (!d) return { etat: 'nouveau', ticket, famille };
  const vu = { matricule: d.matricule, date: d.date_scan, numero_suivi: d.numero_suivi, type: d.type };
  // le ticket imprimé par Kab-lem (même texte) : rien à faire
  if (d.type !== 'bon' && d.qr === String(qr).trim()) return { etat: 'deja_corrige', ticket, famille, deja: vu };
  return { etat: 'doublon', ticket, famille, deja: vu, meme_produit_possible: d.utilisateur_id === utilisateurId && !!Number(d.recent) };
}

function lireQuantite(v) {
  const n = Number(String(v ?? '').replace(/\s/g, ''));
  return Number.isInteger(n) && n > 0 && n <= 99999999 ? n : null;
}

const ligne = (connexion, id) => connexion.query(
  `SELECT id, type, motif, reference, famille, quantite, lot, colis, suffixe, qr, numero_suivi, reference_ancienne, quantite_ancienne
   FROM corrections_tickets WHERE id = ?`, [id]
).then(([[l]]) => l);

function messageDe(l) {
  if (l.type === 'bon') return `Ticket bon : ${l.reference}, ${l.quantite}. Rien à imprimer.`;
  return `N° ${l.numero_suivi} : écrivez ${l.numero_suivi} au marqueur sur le produit. Ticket à imprimer : ${l.reference} · ${l.quantite} · lot ${l.lot}.`;
}

// ---------- Mobile ----------
const mobile = express.Router();

mobile.get('/references', async (req, res, next) => {
  try {
    const q = normaliserReference(req.query.q);
    if (!q) return res.json([]);
    const [l] = await db.query(
      'SELECT reference, famille FROM articles_mp WHERE reference LIKE ? ORDER BY reference LIKE ? DESC, reference LIMIT 10',
      [`%${q}%`, `${q}%`]
    );
    res.json(l.map((a) => ({ reference: normaliserReference(a.reference), famille: a.famille })));
  } catch (err) { next(err); }
});

mobile.post('/lire', async (req, res, next) => {
  try {
    const qr = String(req.body?.qr ?? '').trim().slice(0, 500);
    if (!qr) throw refus(400, 'QR vide');
    res.json(await etatDuQr(db, qr, req.utilisateur.id));
  } catch (err) { next(err); }
});

mobile.post('/valider', async (req, res, next) => {
  const connexion = await db.getConnection();
  try {
    const envoi = String(req.body?.envoi ?? '');
    if (!ENVOI.test(envoi)) throw refus(400, "Identifiant de l'envoi manquant");
    const action = String(req.body?.action ?? '');
    if (!['bon', 'corriger', 'sans_ticket'].includes(action)) throw refus(400, 'Choisissez : Ticket bon, Corriger ou Sans ticket.');
    await connexion.beginTransaction();
    // « Valider » renvoyé (coupure du Wi-Fi) : la même ligne, pas un 2e numéro
    const [[rejoue]] = await connexion.query('SELECT id FROM corrections_tickets WHERE envoi = ?', [envoi]);
    if (rejoue) {
      await connexion.commit();
      const l = await ligne(connexion, rejoue.id);
      return res.json({ ...l, rejoue: true, message: messageDe(l) });
    }

    const qr = action === 'sans_ticket' ? '' : String(req.body?.qr ?? '').trim().slice(0, 500);
    if (action !== 'sans_ticket' && !qr) throw refus(400, 'Scannez le ticket vert du produit.');
    const e = qr ? await etatDuQr(connexion, qr, req.utilisateur.id) : { etat: 'sans_ticket', ticket: null };
    if (e.etat === 'deja_corrige') throw refus(409, 'Ticket déjà corrigé par Kab-lem : rien à faire.');

    let l;
    if (action === 'bon') {
      if (e.etat === 'doublon') throw refus(409, 'DOUBLON : ce ticket est déjà sur un autre produit. Corrigez-le (nouveau ticket).', { etat: e });
      if (e.etat !== 'nouveau') throw refus(409, e.etat === 'illisible' ? 'QR illisible : touchez « Sans ticket ».' : "Ticket incomplet (pas de n° de colis) : corrigez-le (nouveau ticket).");
      if (!e.famille) throw refus(409, `${e.ticket.reference} n'est pas dans les Articles : corrigez la référence.`);
      l = { type: 'bon', motif: null, ...e.ticket, famille: e.famille };
    } else {
      const reference = normaliserReference(req.body?.reference ?? e.ticket?.reference);
      if (!reference) throw refus(400, 'Indiquez la référence.');
      const famille = await familleDe(connexion, reference);
      if (!famille) throw refus(400, `${reference} n'est pas dans les Articles : vérifiez la référence (ou demandez au chef de l'ajouter).`);
      const quantite = lireQuantite(req.body?.quantite);
      if (!quantite) throw refus(400, 'Indiquez la vraie quantité (un nombre entier).');
      const t = e.ticket;
      if (e.etat === 'nouveau' && reference === t.reference) {
        // ticket unique, seule la quantité est fausse : même lot, même colis, même suffixe
        if (quantite === t.quantite) throw refus(400, 'Même référence et même quantité : rien à corriger, touchez « Ticket bon ».');
        l = { type: 'quantite', motif: null, reference, famille, quantite, lot: t.lot, colis: t.colis, suffixe: t.suffixe };
      } else {
        const n = await suivant(connexion, 'lot_kablem');
        if (n > LOT_KABLEM_MAX) throw refus(409, 'Le compteur des lots Kab-lem (2026 9…) est plein : prévenez l\'administrateur.');
        const motif = { doublon: 'doublon', incomplet: 'incomplet', nouveau: 'reference', illisible: 'illisible' }[e.etat] ?? null;
        l = {
          type: e.etat === 'sans_ticket' || e.etat === 'illisible' ? 'sans_ticket' : 'nouveau_lot', motif,
          reference, famille, quantite, lot: String(LOT_KABLEM_DEBUT + n), colis: 1, suffixe: '1',
        };
      }
      l.numero_suivi = await suivant(connexion, 'suivi_correction');
    }
    const [r] = await connexion.query(
      `INSERT INTO corrections_tickets (envoi, type, motif, qr_ancien, ticket_ancien, reference_ancienne, quantite_ancienne,
         reference, famille, quantite, lot, colis, suffixe, qr, ticket, numero_suivi, utilisateur_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [envoi, l.type, l.motif, qr || null, e.ticket?.cle ?? null, e.ticket?.reference ?? null, e.ticket?.quantite ?? null,
        l.reference, l.famille, l.quantite, l.lot, l.colis, String(l.suffixe), l.type === 'bon' ? qr : qrTicket(l), cleTicket(l),
        l.numero_suivi ?? null, req.utilisateur.id]
    );
    await connexion.commit();
    const fait = await ligne(connexion, r.insertId);
    res.status(201).json({ ...fait, message: messageDe(fait) });
  } catch (err) {
    await connexion.rollback().catch(() => {});
    // le même ticket validé au même moment sur un autre téléphone
    if (err.code === 'ER_DUP_ENTRY') return next(refus(409, 'DOUBLON : ce ticket vient d\'être validé sur un autre produit. Rescannez-le.'));
    // rare : deux validations bloquées l'une par l'autre ; renvoyer le même « Valider » est sans risque (même envoi)
    if (err.code === 'ER_LOCK_DEADLOCK') return next(refus(409, 'Serveur occupé : touchez « Valider » encore une fois.'));
    next(err);
  } finally {
    connexion.release();
  }
});

// ---------- Web ----------
const web = express.Router();
const MAX_PDF = 300;

web.get('/', async (req, res, next) => {
  try {
    const [l] = await db.query(
      `SELECT c.id, c.type, c.motif, c.reference, c.famille, c.quantite, c.lot, c.colis, c.suffixe, c.qr, c.numero_suivi,
              c.reference_ancienne, c.quantite_ancienne, c.qr_ancien, c.nb_impressions,
              DATE_FORMAT(c.imprime_le, '%Y-%m-%dT%H:%i:%s') AS imprime_le,
              DATE_FORMAT(c.date_scan, '%Y-%m-%dT%H:%i:%s') AS date_scan, u.matricule,
              NULLIF(TRIM(CONCAT(COALESCE(u.prenom, ''), ' ', COALESCE(u.nom, ''))), '') AS nom
       FROM corrections_tickets c LEFT JOIN utilisateurs u ON u.id = c.utilisateur_id
       ORDER BY c.id DESC`
    );
    res.json(l);
  } catch (err) { next(err); }
});

web.get('/tickets', async (req, res, next) => {
  try {
    const ids = [...new Set(String(req.query.ids ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) throw refus(400, 'Aucun ticket choisi.');
    if (ids.length > MAX_PDF) throw refus(400, `${MAX_PDF} tickets au plus par impression.`);
    const [l] = await db.query(
      `SELECT id, type, reference, famille, quantite, lot, colis, suffixe, qr, numero_suivi,
              DATE_FORMAT(date_scan, '%d/%m/%Y') AS date FROM corrections_tickets
       WHERE id IN (?) AND type <> 'bon' ORDER BY numero_suivi`, [ids]
    );
    if (!l.length) throw refus(404, 'Rien à imprimer : ces tickets sont bons (gardés tels quels) ou n\'existent plus.');
    await db.query('UPDATE corrections_tickets SET nb_impressions = nb_impressions + 1, imprime_le = NOW() WHERE id IN (?)', [l.map((x) => x.id)]);
    res.setHeader('Content-Type', 'application/pdf');
    const nom = l.length === 1 ? `ticket-N${l[0].numero_suivi}` : `tickets-N${l[0].numero_suivi}-a-N${l[l.length - 1].numero_suivi}`;
    res.setHeader('Content-Disposition', `inline; filename="${nom}.pdf"`);
    await pdfTicketsCorriges(l, res); // Qtà Totale = quantité du ticket, en haut et en bas
  } catch (err) { next(err); }
});

const periode = (q) => ({ du: q.du, au: q.au });
const nomRapport = (r) => `rapport-correction-tickets${r.periode.du ? '-du-' + r.periode.du : ''}${r.periode.au ? '-au-' + r.periode.au : ''}`;

web.get('/rapport', async (req, res, next) => {
  try {
    res.json(await construireRapport(db, periode(req.query)));
  } catch (err) { next(err); }
});

web.get('/rapport/pdf', async (req, res, next) => {
  try {
    const r = await construireRapport(db, periode(req.query));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${nomRapport(r)}.pdf"`);
    await pdfRapport(r, res);
  } catch (err) { next(err); }
});

web.get('/rapport/excel', async (req, res, next) => {
  try {
    const r = await construireRapport(db, periode(req.query), { produits: true });
    const wb = excelRapport(r);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${nomRapport(r)}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) { next(err); }
});

// Journal (2026-12-19) : chaque matricule, ce qu'il a fait et ses chiffres
const nomJournal = (j) => `journal-correction-tickets${j.matricule ? '-' + j.matricule.replace(/[^\w-]/g, '') : ''}${j.periode.du ? '-du-' + j.periode.du : ''}${j.periode.au ? '-au-' + j.periode.au : ''}`;
web.get('/journal', async (req, res, next) => {
  try {
    res.json(await construireJournal(db, { ...periode(req.query), matricule: req.query.matricule }));
  } catch (err) { next(err); }
});

web.get('/journal/excel', async (req, res, next) => {
  try {
    const j = await construireJournal(db, { ...periode(req.query), matricule: req.query.matricule });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${nomJournal(j)}.xlsx"`);
    await excelJournal(j).xlsx.write(res);
    res.end();
  } catch (err) { next(err); }
});

// Tout effacer (essais avant la vraie campagne) : tous les produits traités, et les compteurs repartent de zéro
// (prochain lot 202690001, prochain N° 1). Les tickets imprimés pendant les essais doivent être jetés.
web.delete('/', exigerRole('admin'), async (req, res, next) => {
  const connexion = await db.getConnection();
  try {
    if (req.body?.confirmation !== 'EFFACER') throw refus(400, 'Tapez EFFACER pour confirmer.');
    await connexion.beginTransaction();
    const [r] = await connexion.query('DELETE FROM corrections_tickets');
    await connexion.query("UPDATE compteurs SET valeur = 0 WHERE nom IN ('lot_kablem', 'suivi_correction')");
    await connexion.commit();
    res.json({ message: `Tout est effacé (${r.affectedRows} produit(s)). Prochain ticket : lot 202690001, N° 1. Jetez les tickets imprimés pendant les essais.` });
  } catch (err) {
    await connexion.rollback().catch(() => {});
    next(err);
  } finally {
    connexion.release();
  }
});

web.delete('/:id', exigerRole('admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const [[l]] = await db.query('SELECT id, type, reference, numero_suivi, nb_impressions FROM corrections_tickets WHERE id = ?', [id]);
    if (!l) throw refus(404, "Cette ligne n'existe plus : rafraîchissez la page.");
    await db.query('DELETE FROM corrections_tickets WHERE id = ?', [id]);
    const quoi = l.numero_suivi ? `N° ${l.numero_suivi} (${l.reference})` : `ticket bon ${l.reference}`;
    res.json({
      message: `Validation annulée : ${quoi}.${l.nb_impressions ? ' Ce ticket était imprimé : retirez-le du produit et jetez-le.' : ''} Rescannez le produit.`,
    });
  } catch (err) { next(err); }
});

module.exports = { mobile, web, estLotKablem, LOT_KABLEM_DEBUT };
