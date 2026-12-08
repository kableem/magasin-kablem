-- Migration 051 : une demande de matériel avec plusieurs articles (décision du 2026-12-08).
-- Le filiste envoie en une fois plusieurs références (chacune avec sa quantité), pour une seule destination, urgente ou
-- non. Chaque article reste une ligne de demandes_materiel (le magasin le prépare ou le refuse à part : une sortie =
-- une référence) ; les lignes d'une même demande partagent le même « groupe ». Une ligne sans groupe (anciennes
-- demandes) est une demande à elle seule.
-- Rien n'est supprimé : la migration ne fait qu'ajouter une colonne et un index.
USE magasin_kablem;

ALTER TABLE demandes_materiel
  ADD COLUMN groupe CHAR(36) NULL AFTER uuid,
  ADD KEY idx_demande_groupe (groupe);
