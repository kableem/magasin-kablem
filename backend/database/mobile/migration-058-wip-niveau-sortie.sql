-- Migration 058 : sortie des bobines WIP P1 par niveau (décision du 2026-12-16).
-- À une sortie, la bobine WIP la plus entamée part d'abord : niveau 1, puis 2, puis 3. Le magasinier la reconnaît à l'œil.
-- Chaque bobine WIP sortie est notée ici, pour connaître le niveau des bobines qui restent.
-- Rien n'est supprimé : deux colonnes sont ajoutées.
USE magasin_kablem;

ALTER TABLE retours_wip
  ADD COLUMN date_sortie DATETIME NULL,            -- bobine sortie vers la production (NULL : encore au stock)
  ADD COLUMN export_id INT NULL;                   -- sa sortie (page Export)
