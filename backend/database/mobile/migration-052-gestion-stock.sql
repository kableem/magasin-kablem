-- Migration 052 : session « Gestion de stock » sur le mobile (décision du 2026-12-09).
-- Pour mettre le stock réel du magasin dans l'application et travailler en parallèle : un compte séparé (rôle
-- « gestion_stock », mobile seulement, ouvert sur plusieurs téléphones à la fois) scanne l'étiquette d'un emplacement,
-- puis les étiquettes des produits (bobine, cosse, carton de cosses, connecteur), et « Terminer » les ajoute au stock.
-- Tout est accepté : étiquettes en double (après confirmation), tickets manuels ou QR inconnus (référence, lot et
-- quantité saisis à la main). Chaque produit ajouté est gardé ici.
-- Rien n'est supprimé : la migration ne fait qu'ajouter un rôle et une table.
USE magasin_kablem;

ALTER TABLE utilisateurs
  MODIFY role ENUM('admin', 'chef_magasin', 'magasinier', 'planificateur', 'filiste', 'gestion_stock') NOT NULL DEFAULT 'magasinier';

CREATE TABLE IF NOT EXISTS saisies_stock (
  id INT AUTO_INCREMENT PRIMARY KEY,
  envoi CHAR(36) NOT NULL,                     -- un « Terminer » du téléphone (rejoué sans doublon)
  emplacement VARCHAR(10) NOT NULL,
  famille ENUM('bobine', 'cosse', 'carton_cosse', 'connecteur') NOT NULL,
  qr VARCHAR(500) NULL,                        -- texte du QR scanné (NULL : saisie sans QR)
  reference VARCHAR(50) NOT NULL,
  lot VARCHAR(50) NOT NULL,
  quantite INT NOT NULL,
  manuel TINYINT(1) NOT NULL DEFAULT 0,        -- référence, lot ou quantité saisis à la main
  doublon TINYINT(1) NOT NULL DEFAULT 0,       -- étiquette déjà scannée, ajoutée quand même
  reception_id INT NULL,
  utilisateur_id INT NULL,
  date_saisie DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_saisie_envoi (envoi),
  KEY idx_saisie_qr (qr(120)),
  KEY idx_saisie_emplacement (emplacement),
  FOREIGN KEY (reception_id) REFERENCES receptions(id) ON DELETE SET NULL,
  FOREIGN KEY (utilisateur_id) REFERENCES utilisateurs(id) ON DELETE SET NULL
);
