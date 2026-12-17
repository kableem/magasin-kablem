-- Migration 059 : rôle « Correction des tickets » (décision du 2026-12-17).
-- Web (page « Correction des tickets » dans la barre de gauche) et mobile (entrée du menu). Ce que fait la page sera
-- décidé ensuite, pas à pas. Rien n'est supprimé : la migration ne fait qu'ajouter un rôle.
USE magasin_kablem;

ALTER TABLE utilisateurs
  MODIFY role ENUM('admin', 'chef_magasin', 'magasinier', 'planificateur', 'filiste', 'gestion_stock', 'inventaire', 'correction_tickets') NOT NULL DEFAULT 'magasinier';
