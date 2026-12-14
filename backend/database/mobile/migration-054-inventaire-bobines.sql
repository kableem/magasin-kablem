-- Migration 054 : inventaire des bobines (décision du 2026-12-10).
-- Rôle « inventaire » : web (page Inventaire) et mobile (plusieurs téléphones à la fois). Sur le mobile, le compteur
-- scanne l'étiquette d'un emplacement, puis les tickets verts des bobines, et « Terminer » : les bobines comptées sont
-- notées dans une seule liste continue, sans changer le stock de l'application. Tout ce que dit le QR est gardé.
-- Rien n'est supprimé : la migration ne fait qu'ajouter un rôle et une table.
USE magasin_kablem;

ALTER TABLE utilisateurs
  MODIFY role ENUM('admin', 'chef_magasin', 'magasinier', 'planificateur', 'filiste', 'gestion_stock', 'inventaire') NOT NULL DEFAULT 'magasinier';

CREATE TABLE IF NOT EXISTS inventaire_bobines (
  id INT AUTO_INCREMENT PRIMARY KEY,
  envoi CHAR(36) NOT NULL,                     -- un « Terminer » du téléphone (rejoué sans doublon)
  emplacement VARCHAR(10) NOT NULL,
  qr VARCHAR(500) NOT NULL,                    -- texte complet du QR scanné
  lisible TINYINT(1) NOT NULL DEFAULT 1,       -- 0 : QR que l'application ne comprend pas (gardé tel quel)
  reference VARCHAR(50) NULL,
  confection INT NULL,                         -- quantité du ticket vert
  colis INT NULL,                              -- n° de colis
  lot VARCHAR(50) NULL,
  suffixe VARCHAR(10) NULL,
  ticket VARCHAR(80) NULL,                     -- identifiant du colis (« REF|lot-suffixe|n° »)
  utilisateur_id INT NULL,
  date_scan DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_invb_envoi (envoi),
  KEY idx_invb_reference (reference),
  KEY idx_invb_emplacement (emplacement),
  KEY idx_invb_ticket (ticket),
  FOREIGN KEY (utilisateur_id) REFERENCES utilisateurs(id) ON DELETE SET NULL
);
