-- Migration 048 : rôle « filiste » et demandes de matériel (décision du 2026-12-03).
-- Le filiste (production) utilise seulement le mobile : il demande une référence et une quantité en pièces, pour
-- une destination (P1, P2, P3, CET, MCW), avec un commentaire facultatif. Le magasinier voit les demandes dans Export :
-- un toucher prépare la sortie (FIFO, scans habituels) ; la sortie terminée, la demande est « servie ». Il peut aussi la
-- refuser avec un motif. Le filiste suit ses demandes (en attente, en préparation, servie, refusée) et peut annuler
-- une demande encore en attente.
-- Rien n'est supprimé : la migration ne fait qu'ajouter (un rôle, une table).
USE magasin_kablem;

ALTER TABLE utilisateurs
  MODIFY role ENUM('admin', 'chef_magasin', 'magasinier', 'planificateur', 'filiste') NOT NULL DEFAULT 'magasinier';

CREATE TABLE IF NOT EXISTS demandes_materiel (
  id INT AUTO_INCREMENT PRIMARY KEY,
  uuid CHAR(36) NOT NULL,                      -- créé par le téléphone : un renvoi après coupure ne crée pas de doublon
  reference VARCHAR(50) NOT NULL,
  pieces INT NOT NULL,                         -- quantité demandée, en pièces
  destination VARCHAR(10) NOT NULL,
  commentaire VARCHAR(255) NULL,
  statut ENUM('en_attente', 'en_preparation', 'servie', 'refusee', 'annulee') NOT NULL DEFAULT 'en_attente',
  motif_refus VARCHAR(255) NULL,
  demandeur_id INT NULL,                       -- le filiste
  magasinier_id INT NULL,                      -- qui la prépare (ou la refuse)
  preparation_id INT NULL,                     -- la sortie préparée sur le mobile
  export_id INT NULL,                          -- la sortie enregistrée (demande servie)
  colis INT NULL,                              -- colis sortis pour cette demande
  date_demande DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  date_prise DATETIME NULL,
  date_fin DATETIME NULL,
  UNIQUE KEY uq_demande_uuid (uuid),
  KEY idx_demande_statut (statut, date_demande),
  FOREIGN KEY (demandeur_id) REFERENCES utilisateurs(id) ON DELETE SET NULL,
  FOREIGN KEY (magasinier_id) REFERENCES utilisateurs(id) ON DELETE SET NULL,
  FOREIGN KEY (preparation_id) REFERENCES preparations_export(id) ON DELETE SET NULL
);
