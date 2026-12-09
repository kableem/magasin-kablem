// Suppressions de l'administrateur (décision du 2026-12-09) : directement, sans motif ni confirmation.
//
//   POST   /api/admin/stock/supprimer  { ids: [placements] }  une ligne de Gestion de stock : retirée du stock
//   DELETE /api/admin/exports/:id                            une sortie du Détail des sorties : effacée (les produits ne reviennent pas)
//   DELETE /api/admin/demandes/:id                           une demande de la production : effacée
//
// Pour que la vérification du stock reste juste (reçu - réclamé - sorti = en stock), la quantité reçue de la
// ligne d'import baisse d'autant. Une sortie en préparation sur le mobile qui comptait sur ces produits
// (ou sur cette demande) est arrêtée.
const express = require('express');
const db = require('../db');
const { verrouillerStock, libererStock } = require('../verrou-stock');

const router = express.Router();
const refus = (status, message) => Object.assign(new Error(message), { status });

async function arreterPreparations(connexion, ids, motif) {
  if (!ids.length) return;
  await connexion.query(
    "UPDATE preparations_export SET statut = 'annulee', date_fin = NOW(), motif_fin = ? WHERE id IN (?) AND statut = 'en_cours'",
    [motif, ids]
  );
  await connexion.query("UPDATE sorties_urgentes SET statut = 'annulee' WHERE preparation_id IN (?) AND statut = 'posee'", [ids]);
  // une demande de la production en préparation par ces sorties redevient « à servir »
  await connexion.query(
    "UPDATE demandes_materiel SET statut = 'en_attente', preparation_id = NULL, magasinier_id = NULL, date_prise = NULL WHERE preparation_id IN (?) AND statut = 'en_preparation'",
    [ids]
  );
}

// Exécute fn dans une transaction, stock verrouillé
async function enTransaction(fn) {
  const connexion = await db.getConnection();
  try {
    await verrouillerStock(connexion);
    await connexion.beginTransaction();
    const resultat = await fn(connexion);
    await connexion.commit();
    return resultat;
  } catch (err) {
    await connexion.rollback();
    throw err;
  } finally {
    await libererStock(connexion);
    connexion.release();
  }
}

// POST /api/admin/stock/supprimer { ids }
router.post('/stock/supprimer', async (req, res, next) => {
  try {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    if (!ids.length) throw refus(400, 'Aucune ligne de stock à supprimer');
    const total = await enTransaction(async (c) => {
      const [lignes] = await c.query('SELECT id, reception_id, emplacement, quantite FROM placements WHERE id IN (?) FOR UPDATE', [ids]);
      if (!lignes.length) throw refus(404, 'Cette ligne de stock n\'existe plus : rafraîchissez la page.');
      const [preps] = await c.query(
        `SELECT DISTINCT l.preparation_id AS id FROM preparation_lignes l JOIN preparations_export p ON p.id = l.preparation_id AND p.statut = 'en_cours'
         WHERE l.placement_id IN (?)`,
        [lignes.map((l) => l.id)]
      );
      await arreterPreparations(c, preps.map((p) => p.id), "Arrêtée : produits supprimés du stock par l'administrateur");
      for (const l of lignes) {
        await c.query('UPDATE receptions SET quantite = GREATEST(quantite - ?, 0) WHERE id = ?', [l.quantite, l.reception_id]);
        if (l.emplacement) await c.query('DELETE FROM inventaire_scans WHERE reception_id = ? AND emplacement = ?', [l.reception_id, l.emplacement]);
      }
      await c.query('DELETE FROM placements WHERE id IN (?)', [lignes.map((l) => l.id)]);
      return lignes.reduce((s, l) => s + Number(l.quantite), 0);
    });
    res.json({ message: `Supprimé du stock : ${total} produit(s).` });
  } catch (err) { next(err); }
});

// DELETE /api/admin/exports/:id
router.delete('/exports/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await enTransaction(async (c) => {
      const [[e]] = await c.query('SELECT id FROM exports WHERE id = ? FOR UPDATE', [id]);
      if (!e) throw refus(404, 'Cette sortie n\'existe plus : rafraîchissez la page.');
      const [details] = await c.query('SELECT reception_id, SUM(quantite) AS quantite FROM export_details WHERE export_id = ? AND reception_id IS NOT NULL GROUP BY reception_id', [id]);
      for (const d of details) await c.query('UPDATE receptions SET quantite = GREATEST(quantite - ?, 0) WHERE id = ?', [d.quantite, d.reception_id]);
      await c.query('UPDATE demandes_materiel SET export_id = NULL WHERE export_id = ?', [id]);
      await c.query('DELETE FROM exports WHERE id = ?', [id]); // ses détails partent avec elle
    });
    res.json({ message: 'Sortie supprimée.' });
  } catch (err) { next(err); }
});

// DELETE /api/admin/demandes/:id
router.delete('/demandes/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await enTransaction(async (c) => {
      const [[d]] = await c.query('SELECT id, preparation_id FROM demandes_materiel WHERE id = ? FOR UPDATE', [id]);
      if (!d) throw refus(404, 'Cette demande n\'existe plus : rafraîchissez la page.');
      await c.query('DELETE FROM demandes_materiel WHERE id = ?', [id]);
      if (d.preparation_id) await arreterPreparations(c, [d.preparation_id], "Arrêtée : demande supprimée par l'administrateur");
    });
    res.json({ message: 'Demande supprimée.' });
  } catch (err) { next(err); }
});

module.exports = router;
