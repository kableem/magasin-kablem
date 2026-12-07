-- Migration 050 : demande de matériel urgente (décision du 2026-12-03).
-- Le filiste peut marquer sa demande « Urgent » ; pour le magasin (web et mobile), les demandes urgentes passent en
-- premier, en rouge, et la notification le dit.
-- Rien n'est supprimé : la migration ne fait qu'ajouter une colonne.
USE magasin_kablem;

ALTER TABLE demandes_materiel
  ADD COLUMN urgente TINYINT(1) NOT NULL DEFAULT 0 AFTER destination;
