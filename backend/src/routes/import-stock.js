// Import du stock depuis le fichier Excel du magasin (administrateur et chef de magasin, page « Gestion de stock »).
// Décision du 2026-12-14 : tout le stock de l'application est remplacé par celui du fichier, après correction
// de toutes les lignes douteuses dans l'aperçu.
//
//   POST /api/admin/import-stock/fichier?nom=Classeur3.xlsx  (corps : le fichier)  lignes lues + analyse
//   POST /api/admin/import-stock/apercu      { lignes }                            analyse des lignes corrigées
//   POST /api/admin/import-stock             { lignes, confirmation: 'REMPLACER' } stock vidé puis rempli
//
// Rien n'est enregistré tant qu'une ligne est « à corriger ». À l'enregistrement : chaque produit du stock
// actuel est retiré (mouvement « inventaire » vers nulle part, la quantité reçue de sa ligne d'import baisse
// d'autant, comme une suppression de l'administrateur) ; les sorties en préparation sur le mobile sont arrêtées ;
// puis les lignes du fichier entrent au stock sur l'import « IMPORT-STOCK-AAAA-MM-JJ-hhmm », avec leur
// date de réception (colonne « data ») pour l'ordre FIFO.
// Connecteurs déjà entamés dans l'ancienne application (décision du 2026-12-26, migration 064) : chacun est posé sur la
// ligne des cartons pleins de son lot (comme un carton ouvert sur le mobile) et devient un carton entamé avec ses pièces
// restantes et un NOUVEAU ticket, à imprimer depuis la page « Tickets connecteurs » du web et à coller sur le carton.
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const { verrouillerStock, libererStock } = require('../verrou-stock');
const { poserQuantite } = require('./stock');
const { enregistrerMouvements } = require('../historique');
const { lireFichierStock, analyserLignes } = require('../import-stock');
const { typeEmplacement } = require('../plan');
const CE = require('../cartons-entames');

const router = express.Router();
const refus = (status, message) => Object.assign(new Error(message), { status });
const TYPE_RECEPTION = { bobine: 'bobine', bobine_wip: 'bobine', cosse: 'cosse', carton_cosse: 'cosse', connecteur: 'connecteur' };
const FAMILLES = Object.keys(TYPE_RECEPTION);
const LIBELLES = { bobine: 'bobines', bobine_wip: 'bobines WIP', cosse: 'cosses', carton_cosse: 'cartons de cosses', connecteur: 'connecteurs' };
const SUFFIXE = { bobine: 'BOBINES', bobine_wip: 'WIP', cosse: 'COSSES', carton_cosse: 'CARTONS', connecteur: 'CONNECTEURS' };

// GET /stock-par-famille : produits déjà en stock dans l'application, par famille d'emplacement
// (pour prévenir avant d'ajouter une catégorie qui a déjà du stock : elle serait comptée deux fois)
router.get('/stock-par-famille', async (req, res, next) => {
  try {
    const [lignes] = await db.query('SELECT emplacement, SUM(quantite) AS n FROM placements WHERE quantite > 0 GROUP BY emplacement');
    const parFamille = Object.fromEntries(FAMILLES.map((f) => [f, 0]));
    let total = 0;
    for (const l of lignes) {
      const n = Number(l.n);
      total += n;
      const type = typeEmplacement(l.emplacement);
      if (type in parFamille) parFamille[type] += n;
    }
    res.json({ ...parFamille, total });
  } catch (err) { next(err); }
});

// POST /fichier?nom=…
router.post('/fichier', express.raw({ type: '*/*', limit: '25mb' }), async (req, res, next) => {
  try {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw refus(400, 'Fichier vide');
    let lu;
    try {
      lu = await lireFichierStock(req.body, req.query.nom);
    } catch (err) {
      if (!err.status) throw refus(400, `Fichier illisible : ${err.message}`);
      throw err;
    }
    res.json({ feuille: lu.feuille, ...(await analyserLignes(db, lu.lignes)) });
  } catch (err) { next(err); }
});

// POST /apercu { lignes }
router.post('/apercu', async (req, res, next) => {
  try {
    res.json(await analyserLignes(db, req.body?.lignes));
  } catch (err) { next(err); }
});

// Retire tout le stock actuel ; renvoie le nombre de produits retirés
async function viderStock(connexion, utilisateurId, motif = 'Import du stock (Excel) : ancien stock retiré') {
  const [lignes] = await connexion.query(
    `SELECT p.id, p.reception_id, p.emplacement, p.quantite, r.reference, r.lot, r.type, r.taille_bobine
     FROM placements p JOIN receptions r ON r.id = p.reception_id FOR UPDATE`
  );
  if (!lignes.length) return 0;
  // sorties en préparation sur le mobile : arrêtées (leurs produits disparaissent)
  const [preps] = await connexion.query("SELECT id FROM preparations_export WHERE statut = 'en_cours'");
  const ids = preps.map((p) => p.id);
  if (ids.length) {
    await connexion.query("UPDATE preparations_export SET statut = 'annulee', date_fin = NOW(), motif_fin = ? WHERE id IN (?)", [`Arrêtée : ${motif}`, ids]);
    await connexion.query("UPDATE sorties_urgentes SET statut = 'annulee' WHERE preparation_id IN (?) AND statut = 'posee'", [ids]);
    await connexion.query(
      "UPDATE demandes_materiel SET statut = 'en_attente', preparation_id = NULL, magasinier_id = NULL, date_prise = NULL WHERE preparation_id IN (?) AND statut = 'en_preparation'",
      [ids]
    );
  }
  const parLigne = new Map();
  for (const l of lignes) parLigne.set(l.reception_id, (parLigne.get(l.reception_id) ?? 0) + Number(l.quantite));
  for (const [receptionId, quantite] of parLigne) {
    await connexion.query('UPDATE receptions SET quantite = GREATEST(quantite - ?, 0) WHERE id = ?', [quantite, receptionId]);
  }
  await connexion.query('DELETE FROM inventaire_scans WHERE reception_id IN (?)', [[...parLigne.keys()]]);
  await enregistrerMouvements(connexion, lignes.filter((l) => l.emplacement).map((l) => ({
    origine: 'inventaire', ligne: l, quantite: Number(l.quantite), depuis: l.emplacement, vers: null, depuisLiberee: true,
    commentaire: motif, utilisateurId,
  })));
  await connexion.query('DELETE FROM placements');
  return lignes.reduce((s, l) => s + Number(l.quantite), 0);
}

// Stock vidé ou remplacé (décision du 2026-12-25, essais de la gestion de stock) : la liste des étiquettes déjà scannées
// par la session « Gestion de stock » est effacée (on rentre le stock à nouveau sans « étiquette déjà scannée »), et les
// descentes de cartons en cours sont fermées (leurs cosses ne sont plus au stock : le magasinier n'est plus bloqué).
// Le reste de l'historique (imports, sorties, cartons, mouvements…) est gardé. Renvoie le nombre d'étiquettes oubliées.
async function oublierGestionStock(connexion) {
  const [r] = await connexion.query('DELETE FROM saisies_stock');
  await connexion.query("UPDATE descentes_carton SET statut = 'terminee', date_fin = NOW() WHERE statut = 'en_cours'");
  // cartons de connecteurs entamés (sachets) : ils ne sont plus au stock
  await connexion.query("UPDATE cartons_entames SET statut = 'sorti', date_maj = NOW() WHERE statut = 'en_stock'");
  return r.affectedRows;
}

// POST /vider { confirmation: 'VIDER' } : tout le stock de l'application retiré (avant d'importer catégorie par catégorie
// ou de le rentrer avec la gestion de stock du mobile) ; possible aussi quand le stock est déjà vide (l'historique de
// la gestion de stock est effacé)
router.post('/vider', async (req, res, next) => {
  if (String(req.body?.confirmation ?? '').trim().toUpperCase() !== 'VIDER') {
    return next(refus(400, 'Tapez VIDER pour confirmer : tout le stock de l\'application sera retiré.'));
  }
  const connexion = await db.getConnection();
  try {
    await verrouillerStock(connexion);
    await connexion.beginTransaction();
    const retires = await viderStock(connexion, req.utilisateur.id, "Stock vidé par l'administrateur");
    const etiquettes = await oublierGestionStock(connexion);
    await connexion.commit();
    const oubli = etiquettes ? ` Historique de la gestion de stock effacé (${etiquettes} saisie(s)) : plus d'« étiquette déjà scannée ».` : '';
    res.json({ retires, etiquettes, message: `${retires ? `Stock vidé : ${retires} produit(s) retiré(s).` : 'Le stock était déjà vide.'}${oubli}` });
  } catch (err) {
    await connexion.rollback();
    next(err);
  } finally {
    await libererStock(connexion);
    connexion.release();
  }
});

// POST / { lignes, confirmation, famille? }
//   sans famille : tout le stock actuel remplacé par toutes les lignes (confirmation REMPLACER) ;
//   avec famille (bobine, bobine_wip, cosse, carton_cosse) : seules les lignes de cette catégorie sont AJOUTÉES
//   au stock, rien n'est retiré (confirmation AJOUTER) ; les autres catégories peuvent encore être à corriger.
router.post('/', async (req, res, next) => {
  const famille = req.body?.famille || null;
  if (famille && !FAMILLES.includes(famille)) return next(refus(400, 'Catégorie inconnue'));
  const attendu = famille ? 'AJOUTER' : 'REMPLACER';
  if (String(req.body?.confirmation ?? '').trim().toUpperCase() !== attendu) {
    return next(refus(400, famille
      ? 'Tapez AJOUTER pour confirmer : les lignes de cette catégorie seront ajoutées au stock.'
      : 'Tapez REMPLACER pour confirmer : tout le stock actuel de l\'application sera remplacé.'));
  }
  const connexion = await db.getConnection();
  try {
    await verrouillerStock(connexion);
    await connexion.beginTransaction();
    const { lignes, resume } = await analyserLignes(connexion, req.body?.lignes);
    const dansCategorie = (l) => !famille || l.famille === famille;
    const corriger = lignes.filter((l) => l.etat === 'corriger' && dansCategorie(l)).length;
    if (corriger) throw refus(400, `${corriger} ligne(s) encore à corriger : rien n'a été enregistré.`);
    const aImporter = lignes.filter((l) => l.etat === 'ok' && dansCategorie(l));
    if (!aImporter.length) throw refus(400, 'Aucune ligne à importer.');
    const produits = aImporter.reduce((s, l) => s + l.nombre, 0);

    const retires = famille ? 0 : await viderStock(connexion, req.utilisateur.id);
    if (!famille) await oublierGestionStock(connexion);

    const maintenant = new Date();
    const deux = (n) => String(n).padStart(2, '0');
    const numero = `IMPORT-STOCK-${famille ? `${SUFFIXE[famille]}-` : ''}${maintenant.getFullYear()}-${deux(maintenant.getMonth() + 1)}-${deux(maintenant.getDate())}-${deux(maintenant.getHours())}${deux(maintenant.getMinutes())}${deux(maintenant.getSeconds())}`;
    const [imp] = await connexion.query(
      `INSERT INTO imports (numero_livraison, statut, reception, date_envoi, date_creation, date_ajout_stock, cree_par, ajoute_par)
       VALUES (?, 'ajoute', 'terminee', NOW(), NOW(), NOW(), ?, ?)`,
      [numero, req.utilisateur.id, req.utilisateur.id]
    );

    // une ligne d'import par (référence, lot, date de réception, type, pièces par produit, WIP ou non) ;
    // ses produits posés sur leurs emplacements. Pièces de chaque produit = stdpack (receptions.pieces_par_colis).
    // Bobines WIP P1 : leur niveau (1, 2 ou 3) est gardé comme au « Retour WIP P1 » (table retours_wip, sans ticket).
    // Connecteurs entamés : comptés sur la ligne des cartons pleins (pièces du carton plein), leurs pièces restantes
    // vont dans cartons_entames (le stock en pièces de la ligne = cartons × pièces − pièces déjà sorties en sachets).
    const groupes = new Map();
    for (const l of aImporter) {
      const type = TYPE_RECEPTION[l.famille];
      const wip = l.famille === 'bobine_wip';
      const parts = l.famille === 'connecteur' && l.entame && l.entames > 0
        ? [{ nombre: l.nombre - l.entames, pieces: l.pieces, entames: 0 }, { nombre: l.entames, pieces: l.pieces_normales, entames: l.entames }]
        : [{ nombre: l.nombre, pieces: l.pieces, entames: 0 }];
      for (const part of parts) {
        if (!part.nombre) continue;
        const cle = [l.reference, l.lot, l.date, type, wip ? 'wip' : part.pieces ?? '?'].join('|');
        const g = groupes.get(cle) ?? { l, type, wip, pieces: part.pieces ?? null, quantite: 0, places: new Map(), bobinesWip: [], entames: [] };
        g.quantite += part.nombre;
        g.places.set(l.code, (g.places.get(l.code) ?? 0) + part.nombre);
        for (let i = 0; i < part.entames; i++) g.entames.push({ code: l.code, pieces: l.pieces_entame });
        if (wip) g.bobinesWip.push(l);
        groupes.set(cle, g);
      }
    }
    const envoi = crypto.randomUUID();
    const mouvements = [];
    let entames = 0; // cartons de connecteurs entamés créés (nouveau ticket à imprimer)
    for (const g of groupes.values()) {
      const { l, type } = g;
      const lot = (l.lot || l.lot_wip || '').slice(0, 50);
      const [r] = await connexion.query(
        `INSERT INTO receptions (import_id, type, taille_bobine, type_cosse, reference, lot, date_reception, quantite, pieces_par_colis, commentaire, utilisateur_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [imp.insertId, type, type === 'bobine' ? l.taille_bobine ?? 'petite' : null, type === 'cosse' ? l.type_cosse ?? 'plat' : null,
          l.reference, lot, l.date, g.quantite, g.wip ? null : g.pieces,
          g.wip ? 'Import du stock (Excel) : bobines WIP P1' : 'Import du stock (Excel)', req.utilisateur.id]
      );
      const ligne = { reception_id: r.insertId, reference: l.reference, lot, type, taille_bobine: type === 'bobine' ? l.taille_bobine ?? 'petite' : null };
      for (const [code, quantite] of g.places) {
        await poserQuantite(connexion, r.insertId, code, quantite);
        const niveaux = [...new Set(g.bobinesWip.filter((b) => b.code === code).map((b) => b.niveau))].sort().join(' et ');
        const entamesIci = g.entames.filter((e) => e.code === code).length;
        mouvements.push({
          origine: 'inventaire', ligne, quantite, depuis: null, vers: code, utilisateurId: req.utilisateur.id,
          commentaire: g.wip ? `Import du stock (Excel) : bobine WIP P1 · niveau ${niveaux}`
            : `Import du stock (Excel)${entamesIci ? ` · dont ${entamesIci} carton(s) entamé(s) (sachets)` : ''}`,
        });
      }
      for (const e of g.entames) {
        await CE.creerImporte(connexion, {
          reference: l.reference, lot, receptionId: r.insertId, importId: imp.insertId, emplacement: e.code,
          piecesInitiales: g.pieces ?? e.pieces, pieces: e.pieces, utilisateurId: req.utilisateur.id,
        });
        entames++;
      }
      for (const b of g.bobinesWip) {
        await connexion.query(
          `INSERT INTO retours_wip (envoi, mode, ticket, qr, reference, lot, niveau, sortie_connue, emplacement, reception_id, utilisateur_id)
           VALUES (?, 'separee', NULL, ?, ?, ?, ?, 0, ?, ?, ?)`,
          [envoi, `IMPORT-STOCK ligne ${b.n ?? ''}`.trim(), l.reference, lot, b.niveau, b.code, r.insertId, req.utilisateur.id]
        );
      }
    }
    await enregistrerMouvements(connexion, mouvements);
    await connexion.commit();
    const aImprimer = entames
      ? ` ${entames} carton(s) de connecteurs entamé(s) : imprimez leur nouveau ticket (page « Tickets connecteurs » du web) et collez-le sur le carton.`
      : '';
    res.status(201).json({
      numero, famille, retires, ajoutes: produits, lignes: aImporter.length, ignorees: resume.ignorees, entames,
      message: (famille
        ? `${produits} produit(s) ajouté(s) au stock (${aImporter.length} lignes du fichier, ${LIBELLES[famille]}).`
        : `Stock remplacé : ${retires} produit(s) retiré(s), ${produits} produit(s) importé(s) (${aImporter.length} lignes du fichier).`) + aImprimer,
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
