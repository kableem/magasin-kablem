-- Migration 055 : inventaire des bobines avec le ticket blanc du fournisseur (décision du 2026-12-10).
-- Pour chaque bobine, le compteur scanne le ticket vert, puis sur le ticket blanc le code-barres de la référence
-- (« P… ») et celui de la quantité (« Q… »). Le ticket blanc est la source : sa référence et sa quantité corrigent
-- le ticket vert, et le web imprime un nouveau ticket vert (un par un) avec ces valeurs.
-- Rien n'est supprimé : la migration ne fait qu'ajouter des colonnes.
USE magasin_kablem;

ALTER TABLE inventaire_bobines
  ADD COLUMN reference_blanc VARCHAR(50) NULL AFTER ticket,   -- référence du ticket blanc (code Kablem)
  ADD COLUMN quantite_blanc INT NULL AFTER reference_blanc,    -- quantité du ticket blanc (« Quantity (Q) »)
  ADD COLUMN nb_impressions INT NOT NULL DEFAULT 0 AFTER quantite_blanc,
  ADD COLUMN imprime_le DATETIME NULL AFTER nb_impressions;   -- dernière impression du nouveau ticket vert
