-- Migration 056 : niveau des bobines WIP P1 (décision du 2026-12-11).
-- Le magasin ne connaît pas la quantité restante d'une bobine entamée : au retour de la production
-- (« Retour WIP P1 »), le magasinier choisit son niveau (1, 2 ou 3) au lieu d'écrire une quantité.
-- Le niveau est montré quand la bobine ressort (sortie, stock) ; à son prochain retour, l'application
-- propose le même niveau.
-- Rien n'est supprimé : une colonne est ajoutée, et la quantité restante (anciens retours) devient facultative.
USE magasin_kablem;

ALTER TABLE retours_wip
  MODIFY pieces INT NULL,                          -- quantité restante (anciens retours seulement)
  ADD COLUMN niveau TINYINT NULL AFTER pieces;     -- niveau de la bobine : 1, 2 ou 3
