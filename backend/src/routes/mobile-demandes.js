// Demandes de matériel de la production (migrations 048 et 049, décision du 2026-12-03).
// Le filiste (mobile seulement) demande une référence et une quantité (comme une sortie : 1, 2… colis), pour une
// destination. Le magasinier les voit dans Export : « Préparer » lance la sortie de cette quantité (POST
// /api/mobile/export/preparer avec demande_id, FIFO, scans habituels) ; la sortie terminée, la demande est servie
// (« sortie par » son matricule). Sortie annulée : la demande revient « en attente ». Il peut aussi la refuser (motif).
//
//   Filiste :
//     GET  /references?q=       références du catalogue Articles, pour aider la saisie (jamais le stock)
//     POST /                    { uuid, destination, urgente?, lignes: [{ reference, quantite }] } (plusieurs articles)
//     POST /groupe/:g/annuler   toute une demande (ses articles encore en attente)
//     GET  /miennes             ses demandes (les 30 dernières)
//     POST /:id/annuler         une demande encore en attente
//   Magasin (administrateur, chef de magasin, magasinier) :
//     GET  /                    demandes en attente et en préparation, les plus anciennes d'abord (avec le disponible) ;
//                               une demande se gère par article : chacun a son matricule (qui le prépare, l'a sorti ou refusé)
//     GET  /historique          demandes traitées des 7 derniers jours (web) ;
//                               ?page=1&taille=50&du=&au= : une page de demandes, sur la période choisie (tout l'historique)
//     GET  /nombre              demandes en attente : nombre et liste légère (badge, notifications web et mobile)
//     POST /:id/refuser         { motif }
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const { exigerRole, ROLES_MAGASIN } = require('../middleware/auth');
const { lignesEnStock } = require('./stock');
const { retirerReserves } = require('../reservations');
// Destinations du filiste : les lignes de production seulement (pas CET ni MCW)
const DESTINATIONS_FILISTE = ['P1', 'P2', 'P3'];

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refus = (res, status, message) => res.status(status).json({ message });
const filiste = exigerRole('filiste');
const magasin = exigerRole(...ROLES_MAGASIN);

// urgente (migration 050) : demande urgente du filiste, en premier pour le magasin
// les articles d'une même demande (groupe, migration 051) restent ensemble
const ORDRE_A_SERVIR = 'd.urgente DESC, d.date_demande, groupe, d.id';
const SELECT = `SELECT d.id, COALESCE(d.groupe, CONCAT('d', d.id)) AS groupe, d.reference, d.quantite, d.destination, d.urgente = 1 AS urgente, d.statut, d.motif_refus, d.colis, d.export_id,
         DATE_FORMAT(d.date_demande, '%Y-%m-%dT%H:%i:%s') AS date_demande,
         DATE_FORMAT(d.date_prise, '%Y-%m-%dT%H:%i:%s') AS date_prise,
         DATE_FORMAT(d.date_fin, '%Y-%m-%dT%H:%i:%s') AS date_fin,
         f.matricule AS demandeur_matricule,
         m.matricule AS magasinier_matricule, d.preparation_id,
         NULLIF(TRIM(CONCAT(COALESCE(m.prenom, ''), ' ', COALESCE(m.nom, ''))), '') AS magasinier_nom
  FROM demandes_materiel d
  LEFT JOIN utilisateurs f ON f.id = d.demandeur_id
  LEFT JOIN utilisateurs m ON m.id = d.magasinier_id`;

// L'état d'une demande suit sa sortie : sortie terminée → servie ; sortie annulée (ou expirée) → de nouveau en attente
async function synchroniser(connexion = db) {
  await connexion.query(
    `UPDATE demandes_materiel d JOIN preparations_export p ON p.id = d.preparation_id
     SET d.statut = 'servie', d.date_fin = COALESCE(p.date_fin, NOW()), d.export_id = p.export_id, d.colis = p.quantite
     WHERE d.statut = 'en_preparation' AND p.statut = 'terminee'`
  );
  await connexion.query(
    `UPDATE demandes_materiel d JOIN preparations_export p ON p.id = d.preparation_id
     SET d.statut = 'en_attente', d.preparation_id = NULL, d.magasinier_id = NULL, d.date_prise = NULL
     WHERE d.statut = 'en_preparation' AND p.statut = 'annulee'`
  );
}

// Stock disponible pour une sortie (moins ce que les sorties en préparation réservent), par référence
async function disponibleParReference(connexion = db) {
  const lignes = await retirerReserves(connexion, (await lignesEnStock(connexion)).filter((l) => !l.palette_descendue && l.emplacement));
  const parRef = new Map();
  for (const l of lignes) {
    const ref = String(l.reference).toUpperCase();
    const r = parRef.get(ref) ?? { reference: ref, type: l.type, disponible: 0 };
    r.disponible += Number(l.quantite);
    parRef.set(ref, r);
  }
  return parRef;
}

// Famille de chaque référence (bobine, cosse, connecteur) : catalogue Articles, sinon le stock ; absente des deux : rien
async function famillesDe(refs, stock = null) {
  const famille = new Map();
  if (!refs.length) return famille;
  const [articles] = await db.query('SELECT reference, famille FROM articles_mp WHERE reference IN (?)', [refs]);
  for (const a of articles) famille.set(String(a.reference).toUpperCase(), a.famille);
  if (refs.some((r) => !famille.has(r))) {
    stock ??= await disponibleParReference();
    for (const r of refs) {
      const t = String(stock.get(r)?.type ?? '');
      if (!famille.has(r) && t) famille.set(r, t.includes('bobine') ? 'bobine' : t.includes('cosse') ? 'cosse' : 'connecteur');
    }
  }
  return famille;
}

// ---------- Filiste ----------

// GET /references?q= : références du catalogue Articles qui contiennent le texte tapé (10 au plus), pour aider la
// saisie. Le filiste ne voit jamais le stock (ni quantité, ni emplacement).
router.get('/references', filiste, async (req, res, next) => {
  try {
    const q = String(req.query.q ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
    if (!q) return res.json([]);
    const [lignes] = await db.query(
      'SELECT reference, famille FROM articles_mp WHERE reference LIKE ? ORDER BY reference LIKE ? DESC, reference LIMIT 10',
      [`%${q}%`, `${q}%`]
    );
    res.json(lignes.map((l) => ({ reference: String(l.reference).toUpperCase(), famille: l.famille })));
  } catch (err) { next(err); }
});

// POST / : nouvelle demande { uuid, destination, urgente?, lignes: [{ reference, quantite }] } — plusieurs articles
// (migration 051) ; { reference, quantite } seuls valent une demande d'un article. Une même référence répétée est
// additionnée. Chaque article est une ligne (le magasin le prépare ou le refuse à part), toutes dans le même groupe.
const MAX_ARTICLES = 20;
const NOMS_FAMILLE = { bobine: 'bobines', cosse: 'cosses', connecteur: 'connecteurs' };

// Une demande = un seul produit (décision du 2026-12-16) : des bobines seulement, ou des cosses seulement, ou des
// connecteurs seulement. Depuis le 2026-12-21, une demande de bobines peut avoir plusieurs références (chaque article
// se gère à part au magasin, un magasinier par article). Famille : catalogue Articles, sinon le stock.
// Renvoie le message de refus, ou null.
async function refusMelange(parRef) {
  const refs = [...parRef.keys()];
  if (refs.length < 2) return null;
  const famille = await famillesDe(refs);
  const inconnue = refs.find((r) => !famille.has(r));
  if (inconnue) return `${inconnue} n'est pas dans les articles du magasin : envoyez-la seule, dans une demande à part.`;
  const familles = [...new Set(refs.map((r) => famille.get(r)))];
  if (familles.length > 1) {
    return `Ne mélangez pas ${familles.map((f) => NOMS_FAMILLE[f] ?? f).join(' et ')} : une demande contient des bobines seulement, ou des cosses seulement, ou des connecteurs seulement.`;
  }
  return null;
}
router.post('/', filiste, async (req, res, next) => {
  const connexion = await db.getConnection();
  try {
    const uuid = String(req.body?.uuid ?? '');
    if (!UUID.test(uuid)) return refus(res, 400, "Identifiant de la demande (uuid) manquant ou invalide");
    const destination = String(req.body?.destination ?? '').trim().toUpperCase();
    const urgente = req.body?.urgente === true || req.body?.urgente === 1 || req.body?.urgente === '1';
    const brutes = Array.isArray(req.body?.lignes) ? req.body.lignes : [{ reference: req.body?.reference, quantite: req.body?.quantite }];
    if (!brutes.length) return refus(res, 400, 'Ajoutez au moins un article à la demande.');
    const parRef = new Map();
    for (const l of brutes) {
      const reference = String(l?.reference ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
      const quantite = Number(l?.quantite);
      if (!reference) return refus(res, 400, 'Indiquez la référence de chaque article.');
      // une référence absente du catalogue Articles est acceptée aussi : le magasin voit la demande
      if (reference.length > 50) return refus(res, 400, `La référence ${reference.slice(0, 20)}… ne doit pas dépasser 50 caractères.`);
      if (!Number.isInteger(quantite) || quantite <= 0) return refus(res, 400, `Indiquez la quantité de ${reference} (un nombre entier, ex. 1 ou 2).`);
      parRef.set(reference, (parRef.get(reference) ?? 0) + quantite);
    }
    if (parRef.size > MAX_ARTICLES) return refus(res, 400, `Une demande a au plus ${MAX_ARTICLES} articles : envoyez le reste dans une autre demande.`);
    if (!DESTINATIONS_FILISTE.includes(destination)) return refus(res, 400, `Choisissez la destination : ${DESTINATIONS_FILISTE.join(', ')}.`);
    const melange = await refusMelange(parRef);
    if (melange) return refus(res, 400, melange);
    // même uuid renvoyé (coupure du Wi-Fi) : la même demande, pas de doublon
    const [deja] = await db.query(`${SELECT} WHERE d.groupe = ? OR d.uuid = ? ORDER BY d.id`, [uuid, uuid]);
    if (deja.length) return res.json({ demande: deja[0], demandes: deja, message: 'Demande déjà envoyée.' });
    await connexion.beginTransaction();
    const ids = [];
    for (const [reference, quantite] of parRef) {
      const [r] = await connexion.query(
        'INSERT INTO demandes_materiel (uuid, groupe, reference, quantite, destination, urgente, demandeur_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [ids.length ? crypto.randomUUID() : uuid, uuid, reference, quantite, destination, urgente ? 1 : 0, req.utilisateur.id]
      );
      ids.push(r.insertId);
    }
    await connexion.commit();
    const [demandes] = await db.query(`${SELECT} WHERE d.id IN (?) ORDER BY d.id`, [ids]);
    const resume = [...parRef].map(([r, q]) => `${q} × ${r}`).join(', ');
    res.status(201).json({
      demande: demandes[0], demandes,
      message: `${urgente ? 'Demande URGENTE envoyée' : 'Demande envoyée'} au magasin pour ${destination} : ${resume}.`,
    });
  } catch (err) {
    await connexion.rollback().catch(() => {});
    next(err);
  } finally {
    connexion.release();
  }
});

// GET /miennes : les demandes du filiste
router.get('/miennes', filiste, async (req, res, next) => {
  try {
    await synchroniser();
    // les 30 dernières demandes (tous leurs articles), les plus récentes d'abord
    const [lignes] = await db.query(
      `${SELECT} WHERE d.demandeur_id = ? AND COALESCE(d.groupe, CONCAT('d', d.id)) IN (
         SELECT g FROM (SELECT COALESCE(groupe, CONCAT('d', id)) AS g, MAX(id) AS m FROM demandes_materiel WHERE demandeur_id = ?
                        GROUP BY g ORDER BY m DESC LIMIT 30) AS dernieres)
       ORDER BY d.id DESC`,
      [req.utilisateur.id, req.utilisateur.id]
    );
    res.json(lignes);
  } catch (err) { next(err); }
});

// POST /groupe/:groupe/annuler : toute la demande ; seuls les articles encore en attente sont annulés
router.post('/groupe/:groupe/annuler', filiste, async (req, res, next) => {
  try {
    await synchroniser();
    const g = String(req.params.groupe);
    const [r] = await db.query(
      "UPDATE demandes_materiel SET statut = 'annulee', date_fin = NOW() WHERE COALESCE(groupe, CONCAT('d', id)) = ? AND demandeur_id = ? AND statut = 'en_attente'",
      [g, req.utilisateur.id]
    );
    if (!r.affectedRows) return refus(res, 409, 'Cette demande est déjà prise par le magasin : elle ne peut plus être annulée.');
    res.json({ message: r.affectedRows > 1 ? `Demande annulée (${r.affectedRows} articles).` : 'Demande annulée.' });
  } catch (err) { next(err); }
});

// POST /:id/annuler : un article encore en attente (pas encore pris par le magasin)
router.post('/:id/annuler', filiste, async (req, res, next) => {
  try {
    await synchroniser();
    const [r] = await db.query(
      "UPDATE demandes_materiel SET statut = 'annulee', date_fin = NOW() WHERE id = ? AND demandeur_id = ? AND statut = 'en_attente'",
      [Number(req.params.id), req.utilisateur.id]
    );
    if (!r.affectedRows) return refus(res, 409, 'Cette demande est déjà prise par le magasin : elle ne peut plus être annulée.');
    res.json({ message: 'Demande annulée.' });
  } catch (err) { next(err); }
});

// ---------- Magasin ----------

// GET / : demandes à servir (en attente, puis en préparation), avec les colis proposés.
// Gestion par article (2026-12-21) : plusieurs magasiniers se partagent une demande, chacun prépare un article avec son
// matricule. Tant qu'un article de la demande reste à faire, ses articles déjà sortis ou refusés sont renvoyés aussi
// (avec le matricule de qui l'a fait) : chacun voit où en est la demande.
router.get('/', magasin, async (req, res, next) => {
  try {
    await synchroniser();
    // les articles à montrer, lus par les index (statut, groupe) : la page reste rapide quand l'historique grandit
    const [ouverts] = await db.query(
      `SELECT id FROM demandes_materiel WHERE statut IN ('en_attente', 'en_preparation')
       UNION
       SELECT id FROM demandes_materiel WHERE statut IN ('servie', 'refusee') AND groupe IN (
         SELECT g FROM (SELECT DISTINCT groupe AS g FROM demandes_materiel WHERE groupe IS NOT NULL AND statut IN ('en_attente', 'en_preparation')) AS ouvertes)`
    );
    const [lignes] = ouverts.length
      ? await db.query(`${SELECT} WHERE d.id IN (?) ORDER BY ${ORDRE_A_SERVIR}`, [ouverts.map((o) => o.id)])
      : [[]];
    const stock = await disponibleParReference();
    // famille de chaque article : le magasinier ne voit que son produit (bobines, cosses ou connecteurs)
    const familles = await famillesDe([...new Set(lignes.map((d) => String(d.reference).toUpperCase()))], stock);
    res.json(lignes.map((d) => {
      const ref = String(d.reference).toUpperCase();
      return { ...d, famille: familles.get(ref) ?? null, disponible: stock.get(ref)?.disponible ?? 0 };
    }));
  } catch (err) { next(err); }
});

// GET /historique : demandes traitées des 7 derniers jours (servies, refusées, annulées), les plus récentes d'abord (web)
// Avec ?page= : une page de demandes (tous leurs articles traités, une demande n'est jamais coupée entre deux pages),
// sur la période du/au (sans dates : les 7 derniers jours) → { lignes, total (demandes), page, taille }
const JOUR = /^\d{4}-\d{2}-\d{2}$/;
const GROUPE = "COALESCE(d.groupe, CONCAT('d', d.id))";
router.get('/historique', magasin, async (req, res, next) => {
  try {
    await synchroniser();
    if (req.query.page === undefined) {
      const [lignes] = await db.query(
        `${SELECT} WHERE d.statut IN ('servie', 'refusee', 'annulee') AND d.date_demande >= NOW() - INTERVAL 7 DAY ORDER BY d.date_demande DESC, d.id DESC LIMIT 200`
      );
      return res.json(lignes);
    }
    const conditions = ["d.statut IN ('servie', 'refusee', 'annulee')"];
    const valeurs = [];
    const du = JOUR.test(String(req.query.du ?? '')) ? String(req.query.du) : '';
    const au = JOUR.test(String(req.query.au ?? '')) ? String(req.query.au) : '';
    if (!du && !au) conditions.push('d.date_demande >= NOW() - INTERVAL 7 DAY');
    if (du) {
      conditions.push('d.date_demande >= ?');
      valeurs.push(du);
    }
    if (au) {
      conditions.push('d.date_demande < DATE_ADD(?, INTERVAL 1 DAY)');
      valeurs.push(au);
    }
    const ou = conditions.join(' AND ');
    const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
    const taille = Math.min(200, Math.max(1, Math.floor(Number(req.query.taille)) || 50));
    const [[{ total }]] = await db.query(`SELECT COUNT(DISTINCT ${GROUPE}) AS total FROM demandes_materiel d WHERE ${ou}`, valeurs);
    const [groupes] = await db.query(
      `SELECT ${GROUPE} AS g FROM demandes_materiel d WHERE ${ou} GROUP BY g ORDER BY MAX(d.date_demande) DESC, MAX(d.id) DESC LIMIT ? OFFSET ?`,
      [...valeurs, taille, (page - 1) * taille]
    );
    const [lignes] = groupes.length
      ? await db.query(`${SELECT} WHERE ${ou} AND ${GROUPE} IN (?) ORDER BY d.date_demande DESC, d.id DESC`, [...valeurs, groupes.map((x) => x.g)])
      : [[]];
    res.json({ lignes, total: Number(total), page, taille });
  } catch (err) { next(err); }
});

// GET /nombre : demandes en attente (badge du menu)
router.get('/nombre', magasin, async (req, res, next) => {
  try {
    await synchroniser();
    // les demandes en attente (légères) : le web et le mobile du magasin préviennent à chaque nouvelle demande
    const [demandes] = await db.query(`${SELECT} WHERE d.statut = 'en_attente' ORDER BY ${ORDRE_A_SERVIR}`);
    res.json({
      en_attente: demandes.length,
      demandes: demandes.map((d) => ({ id: d.id, groupe: d.groupe, reference: d.reference, quantite: d.quantite, destination: d.destination, urgente: !!d.urgente, demandeur_matricule: d.demandeur_matricule, date_demande: d.date_demande })),
    });
  } catch (err) { next(err); }
});

// POST /:id/refuser { motif }
router.post('/:id/refuser', magasin, async (req, res, next) => {
  try {
    const motif = String(req.body?.motif ?? '').trim().slice(0, 255);
    if (!motif) return refus(res, 400, 'Indiquez le motif du refus (ex. stock insuffisant).');
    await synchroniser();
    const [r] = await db.query(
      "UPDATE demandes_materiel SET statut = 'refusee', motif_refus = ?, magasinier_id = ?, date_fin = NOW() WHERE id = ? AND statut = 'en_attente'",
      [motif, req.utilisateur.id, Number(req.params.id)]
    );
    if (!r.affectedRows) return refus(res, 409, "Cette demande n'est plus en attente : rafraîchissez la liste.");
    res.json({ message: 'Demande refusée : le filiste voit le motif.' });
  } catch (err) { next(err); }
});

// Préparation d'une sortie pour une demande (appelé par POST /api/mobile/export/preparer, dans sa transaction) :
// la demande doit être en attente ; elle passe « en préparation », liée à la sortie.
async function prendreDemande(connexion, demandeId, preparationId, utilisateurId) {
  const [r] = await connexion.query(
    "UPDATE demandes_materiel SET statut = 'en_preparation', preparation_id = ?, magasinier_id = ?, date_prise = NOW() WHERE id = ? AND statut = 'en_attente'",
    [preparationId, utilisateurId, demandeId]
  );
  return r.affectedRows > 0;
}

async function demandeEnAttente(connexion, demandeId) {
  await synchroniser(connexion);
  const [[d]] = await connexion.query("SELECT id, reference, destination, statut FROM demandes_materiel WHERE id = ? FOR UPDATE", [demandeId]);
  return d ?? null;
}

module.exports = router;
module.exports.synchroniser = synchroniser;
module.exports.prendreDemande = prendreDemande;
module.exports.demandeEnAttente = demandeEnAttente;
