// Page « Règles » du web (administrateur) : GET /api/regles,
// PUT /api/regles { etiquette_libre?: { import, export, wip }, rangement_libre?: [familles], wip_reference_seule?: bool } (les règles absentes ne changent pas)
// Tous les comptes connectés : GET /api/mobile/regles (téléphone, aussi sans réseau ; plan 2D et 3D du web)
const express = require('express');
const db = require('../db');
const { lireRegles, enregistrerRegles, FAMILLES_PAR_OPERATION } = require('../regles');

const router = express.Router();

router.get('/', async (_req, res, next) => {
  try {
    res.json({ ...(await lireRegles()), familles_par_operation: FAMILLES_PAR_OPERATION });
  } catch (err) { next(err); }
});

router.put('/', async (req, res, next) => {
  try {
    const regles = await enregistrerRegles(db, req.body);
    res.json({ ...regles, familles_par_operation: FAMILLES_PAR_OPERATION, message: 'Règles enregistrées.' });
  } catch (err) { next(err); }
});

// Téléphone : seulement les règles (pas de modification)
const mobile = express.Router();
mobile.get('/', async (_req, res, next) => {
  try {
    res.json(await lireRegles());
  } catch (err) { next(err); }
});

module.exports = { web: router, mobile };
