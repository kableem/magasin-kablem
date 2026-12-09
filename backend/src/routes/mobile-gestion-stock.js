// Session « Gestion de stock » sur le mobile (migration 052, décision du 2026-12-09).
// Pour mettre le stock réel du magasin dans l'application et travailler en parallèle avec le terrain.
// Compte « gestion de stock » (plusieurs téléphones à la fois) et administrateur seulement.
//
//   GET  /api/mobile/gestion-stock/emplacements/:code   l'emplacement scanné et ce que l'application y a déjà
//   POST /api/mobile/gestion-stock/lire { qr }          ce que dit un QR (ticket vert, étiquette de carton, sinon rien)
//                                                       et s'il a déjà été scanné (étiquettes en double)
//   POST /api/mobile/gestion-stock/emplacements/:code   { envoi, produits: [...] }  « Terminer » : produits ajoutés au stock
//
// Ici tout est accepté : n'importe quel emplacement du magasin (sans règle de niveau), une étiquette déjà scannée
// (le téléphone a demandé confirmation), un ticket manuel ou un QR inconnu (référence, lot et quantité saisis).
// Les produits vont sur les lignes de l'import « GESTION-STOCK-AAAA-MM-JJ » du jour (au stock) ; le reste de
// l'application (export FIFO, rangement, vérification…) les traite comme le reste du stock.
const express = require('express');
const db = require('../db');
const R = require('../rangement');
const C = require('../cartons');
const { verrouillerStock, libererStock } = require('../verrou-stock');
const { lignesEnStock, poserQuantite } = require('./stock');
const { capaciteTampon } = require('../parametres');
const { enregistrerMouvements } = require('../historique');
const { typesDuCatalogue, normaliserReference } = require('../articles');
const { lireTicket, lireEmplacement } = require('../ticket');
const { nomEmplacement } = require('../plan');

const router = express.Router();
const refus = (status, message) => Object.assign(new Error(message), { status });

const FAMILLES = ['bobine', 'cosse', 'carton_cosse', 'connecteur'];
const LIBELLES = { bobine: ['bobine', 'bobines'], cosse: ['cosse', 'cosses'], carton_cosse: ['carton de cosses', 'cartons de cosses'], connecteur: ['connecteur', 'connecteurs'] };
const MAX_PRODUITS = 500;
const MAX_QUANTITE = 1000000;

async function codeValide(connexion, brut) {
  const code = lireEmplacement(brut);
  if (!code || !R.emplacementValide(code, await capaciteTampon(connexion))) throw refus(400, `« ${String(brut).slice(0, 30)} » n'est pas un emplacement du magasin.`);
  return code;
}

// GET /emplacements/:code
router.get('/emplacements/:code', async (req, res, next) => {
  try {
    const code = await codeValide(db, req.params.code);
    const contenu = (await lignesEnStock(db)).filter((l) => l.emplacement === code)
      .map((l) => ({ reference: l.reference, lot: l.lot, type: l.type, quantite: Number(l.quantite) }));
    res.json({ code, nom: nomEmplacement(code), niveau: R.lireCode(code)?.niveau ?? null, tampon: R.estTampon(code), type: R.typeEmplacement(code), contenu });
  } catch (err) { next(err); }
});

// Lecture d'un QR : { sorte, reference, lot, quantite, colis } ; null si l'application ne le comprend pas
async function lireQr(connexion, qr) {
  const carton = C.lireEtiquetteCarton(qr);
  if (carton) {
    // carton connu de l'application : son nombre de cosses ; sinon le magasinier le saisit
    const [[k]] = await connexion.query(`${C.SELECT_CARTON} WHERE c.date_etiquette = ?`, [carton.date]);
    const cosses = k ? (await C.cossesDuCarton(connexion, k.id)).length : 0;
    return { sorte: 'carton', reference: carton.reference, lot: carton.lot.split('/')[0], quantite: cosses || null, pieces: carton.pieces, colis: null };
  }
  const t = lireTicket(qr);
  if (t) return { sorte: t.cle ? 'ticket' : 'lot', reference: normaliserReference(t.reference), lot: t.suffixe ? `${t.lot}-${t.suffixe}` : t.lot, quantite: t.cle ? 1 : t.quantite, colis: t.colis, pieces: t.confection };
  return null;
}

// POST /lire { qr }
router.post('/lire', async (req, res, next) => {
  try {
    const qr = String(req.body?.qr ?? '').trim().slice(0, 500);
    if (!qr) throw refus(400, 'QR vide');
    const lecture = await lireQr(db, qr);
    const [deja] = await db.query(
      `SELECT s.emplacement, DATE_FORMAT(s.date_saisie, '%Y-%m-%dT%H:%i:%s') AS date, u.matricule
       FROM saisies_stock s LEFT JOIN utilisateurs u ON u.id = s.utilisateur_id WHERE s.qr = ? ORDER BY s.id DESC LIMIT 5`,
      [qr]
    );
    res.json({ lecture, deja: deja.map((d) => ({ ...d, nom: nomEmplacement(d.emplacement) })) });
  } catch (err) { next(err); }
});

// Import « GESTION-STOCK » du jour (créé au premier « Terminer »)
async function importDuJour(connexion, utilisateurId) {
  const numero = `GESTION-STOCK-${new Date().toISOString().slice(0, 10)}`;
  const [[imp]] = await connexion.query('SELECT id FROM imports WHERE numero_livraison = ? FOR UPDATE', [numero]);
  if (imp) return imp.id;
  const [r] = await connexion.query(
    `INSERT INTO imports (numero_livraison, statut, reception, date_envoi, date_creation, date_ajout_stock, cree_par, ajoute_par)
     VALUES (?, 'ajoute', 'terminee', NOW(), NOW(), NOW(), ?, ?)`,
    [numero, utilisateurId, utilisateurId]
  );
  return r.insertId;
}

// Un produit envoyé par le téléphone, contrôlé
function lireProduit(p, i) {
  const n = i + 1;
  const famille = String(p?.famille ?? '');
  if (!FAMILLES.includes(famille)) throw refus(400, `Produit n° ${n} : famille inconnue (bobine, cosse, carton de cosses ou connecteur).`);
  const reference = normaliserReference(String(p.reference ?? '').trim()).slice(0, 50);
  if (!reference) throw refus(400, `Produit n° ${n} : référence manquante.`);
  const lot = String(p.lot ?? '').trim().slice(0, 50) || 'SANS LOT';
  const quantite = Number(p.quantite);
  if (!Number.isInteger(quantite) || quantite < 1 || quantite > MAX_QUANTITE) throw refus(400, `Produit n° ${n} (${reference}) : quantité invalide.`);
  const qr = String(p.qr ?? '').trim().slice(0, 500) || null;
  return { famille, reference, lot, quantite, qr, manuel: !!p.manuel, doublon: !!p.doublon };
}

// POST /emplacements/:code { envoi, produits }
router.post('/emplacements/:code', async (req, res, next) => {
  const connexion = await db.getConnection();
  try {
    await verrouillerStock(connexion);
    await connexion.beginTransaction();
    const code = await codeValide(connexion, req.params.code);
    const envoi = String(req.body?.envoi ?? '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(envoi)) throw refus(400, 'Identifiant de l\'envoi manquant');
    const brut = Array.isArray(req.body?.produits) ? req.body.produits : null;
    if (!brut?.length) throw refus(400, 'Aucun produit scanné');
    if (brut.length > MAX_PRODUITS) throw refus(400, `${MAX_PRODUITS} produits au maximum par emplacement`);

    // Envoi déjà reçu (réseau coupé pendant la réponse) : rien n'est ajouté deux fois
    const [[deja]] = await connexion.query('SELECT COUNT(*) AS n, SUM(quantite) AS total FROM saisies_stock WHERE envoi = ?', [envoi]);
    if (Number(deja.n)) {
      await connexion.commit();
      const total = Number(deja.total);
      return res.json({ code, total, rejoue: true, message: `${nomEmplacement(code)} : ${total} produit${total > 1 ? 's' : ''} déjà ajouté${total > 1 ? 's' : ''} au stock.` });
    }

    const produits = brut.map(lireProduit);
    const catalogue = await typesDuCatalogue(connexion, produits.map((p) => p.reference));
    const importId = await importDuJour(connexion, req.utilisateur.id);
    const lignes = new Map(); // reception_id -> { ligne, quantite }
    for (const p of produits) {
      const connu = catalogue.get(p.reference);
      const type = p.famille === 'carton_cosse' ? 'cosse' : p.famille;
      const taille = type === 'bobine' ? (connu?.type === 'bobine' ? connu.taille_bobine : 'petite') : null;
      const typeCosse = type === 'cosse' ? (connu?.type === 'cosse' ? connu.type_cosse : 'plat') : null;
      const [[existante]] = await connexion.query(
        'SELECT id, reference, lot, type, taille_bobine, type_cosse FROM receptions WHERE import_id = ? AND reference = ? AND lot = ? AND type = ? FOR UPDATE',
        [importId, p.reference, p.lot, type]
      );
      let ligne = existante;
      if (!ligne) {
        const [r] = await connexion.query(
          `INSERT INTO receptions (import_id, type, taille_bobine, type_cosse, reference, lot, date_reception, quantite, commentaire, utilisateur_id)
           VALUES (?, ?, ?, ?, ?, ?, NOW(), 0, 'Gestion de stock', ?)`,
          [importId, type, taille, typeCosse, p.reference, p.lot, req.utilisateur.id]
        );
        ligne = { id: r.insertId, reference: p.reference, lot: p.lot, type, taille_bobine: taille, type_cosse: typeCosse };
      }
      await connexion.query('UPDATE receptions SET quantite = quantite + ? WHERE id = ?', [p.quantite, ligne.id]);
      await poserQuantite(connexion, ligne.id, code, p.quantite);
      await connexion.query(
        `INSERT INTO saisies_stock (envoi, emplacement, famille, qr, reference, lot, quantite, manuel, doublon, reception_id, utilisateur_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [envoi, code, p.famille, p.qr, p.reference, p.lot, p.quantite, p.manuel, p.doublon, ligne.id, req.utilisateur.id]
      );
      // ticket d'un colis : « Ranger le magasin » retrouve ce colis à sa place (une étiquette en double : la 1re seulement)
      const t = p.qr && !p.manuel ? lireTicket(p.qr) : null;
      if (t?.cle) {
        await connexion.query(
          'INSERT IGNORE INTO inventaire_scans (ticket, qr_brut, emplacement, reception_id, quantite, utilisateur_id) VALUES (?, ?, ?, ?, 1, ?)',
          [t.cle, p.qr, code, ligne.id, req.utilisateur.id]
        );
      }
      const a = lignes.get(ligne.id) ?? { ligne, quantite: 0 };
      a.quantite += p.quantite;
      lignes.set(ligne.id, a);
    }
    await enregistrerMouvements(connexion, [...lignes.values()].map((a) => ({
      origine: 'inventaire', ligne: { ...a.ligne, reception_id: a.ligne.id }, quantite: a.quantite, depuis: null, vers: code,
      commentaire: 'Gestion de stock : scanné sur place', utilisateurId: req.utilisateur.id,
    })));
    await connexion.commit();

    const total = produits.reduce((s, p) => s + p.quantite, 0);
    const parFamille = FAMILLES.map((f) => [f, produits.filter((p) => p.famille === f).length]).filter(([, n]) => n).map(([f, n]) => `${n} ${LIBELLES[f][n > 1 ? 1 : 0]}`);
    res.json({
      code, total, rejoue: false,
      message: `${nomEmplacement(code)} : ${total} produit${total > 1 ? 's' : ''} ajouté${total > 1 ? 's' : ''} au stock (${parFamille.join(', ')}).`,
    });
  } catch (err) {
    await connexion.rollback();
    next(err);
  } finally {
    await libererStock(connexion);
    connexion.release();
  }
});

module.exports = router;
