-- Migration 057 : import du stock depuis le fichier Excel du magasin (décision du 2026-12-14).
-- Chaque ligne du fichier donne le stdpack : les pièces d'un produit (comme la quantité du ticket vert).
-- Les produits importés n'ont pas de ticket scanné : leurs pièces par produit sont gardées sur leur ligne d'import,
-- pour les afficher dans Gestion de stock. Les bobines WIP n'en ont pas (leur niveau 1, 2 ou 3 va dans retours_wip).
-- Rien n'est supprimé : une colonne est ajoutée.
USE magasin_kablem;

ALTER TABLE receptions
  ADD COLUMN pieces_par_colis INT NULL;            -- pièces de chaque produit (stdpack du fichier), import du stock seulement
