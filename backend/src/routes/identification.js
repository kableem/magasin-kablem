const express = require('express');
const CODES = require('../../database/donnees/codes-fournisseur.json'); // [code Kablem, code fournisseur] (fichier Yosr_Codici_Fornitore)

const router = express.Router();

// majuscules, sans espaces ni tirets, points, barres… : « 10142348-005 vlf » = « 10142348005VLF »
const normaliser = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const INDEX = CODES.map(([kablem, fournisseur]) => ({ code_kablem: kablem, code_fournisseur: fournisseur, n: normaliser(fournisseur) }));
const MAX = 50;

// GET /api/identification?q=CODE_FOURNISSEUR → les codes Kablem correspondants
// d'abord le code exact, puis les codes qui commencent par ce qui est écrit, puis ceux qui le contiennent
router.get('/', (req, res) => {
  const q = normaliser(req.query.q);
  if (q.length < 2) return res.json({ total: 0, resultats: [] });
  const rang = (c) => (c.n === q ? 0 : c.n.startsWith(q) ? 1 : c.n.includes(q) ? 2 : -1);
  const trouves = INDEX.map((c) => ({ c, r: rang(c) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.c.code_fournisseur.localeCompare(b.c.code_fournisseur) || a.c.code_kablem.localeCompare(b.c.code_kablem));
  res.json({
    total: trouves.length,
    resultats: trouves.slice(0, MAX).map(({ c, r }) => ({ code_kablem: c.code_kablem, code_fournisseur: c.code_fournisseur, exact: r === 0 })),
  });
});

module.exports = router;
