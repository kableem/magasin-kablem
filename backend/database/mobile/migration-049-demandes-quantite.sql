-- Migration 049 : demandes de matériel en quantité (décision du 2026-12-03).
-- Le filiste demande une quantité, comme une sortie (1, 2, 3… colis de la référence), et plus des pièces ; plus de
-- commentaire. La colonne pieces reste (anciennes demandes), elle devient facultative.
-- Rien n'est supprimé : la migration ne fait qu'ajouter une colonne.
USE magasin_kablem;

ALTER TABLE demandes_materiel
  ADD COLUMN quantite INT NULL AFTER reference,
  MODIFY COLUMN pieces INT NULL;
