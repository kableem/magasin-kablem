-- Migration 060 : correction des tickets (décision du 2026-12-17).
-- Chaque produit du magasin doit porter un ticket unique « référence;quantité;colis;lot;suffixe ». Le compte
-- « Correction des tickets » scanne TOUS les produits (même les bons) : un ticket déjà vu sur un autre produit est un
-- doublon. Un nouveau ticket Kab-lem a un lot 2026 9 + compteur (2026900001, 2026900002…), n° de colis 1, suffixe 1.
-- Le stock, les emplacements et les dates ne changent pas (le stock sera entré ensuite par le fichier Excel).
-- Rien n'est supprimé : la migration ne fait qu'ajouter deux tables.
USE magasin_kablem;

-- Compteurs du serveur (un numéro n'est jamais donné deux fois, même avec plusieurs téléphones en même temps)
CREATE TABLE IF NOT EXISTS compteurs (
  nom VARCHAR(30) PRIMARY KEY,
  valeur INT NOT NULL DEFAULT 0
);
INSERT IGNORE INTO compteurs (nom, valeur) VALUES ('lot_kablem', 0), ('suivi_correction', 0);

-- Un produit traité : ticket gardé (bon), quantité corrigée (même lot), nouveau lot (doublon, référence fausse,
-- ticket incomplet) ou sans ticket (pas d'étiquette, QR illisible)
CREATE TABLE IF NOT EXISTS corrections_tickets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  envoi CHAR(36) NOT NULL,                      -- « Valider » du téléphone (rejoué sans doublon)
  type ENUM('bon', 'quantite', 'nouveau_lot', 'sans_ticket') NOT NULL,
  motif VARCHAR(20) NULL,                       -- nouveau lot : doublon, reference, incomplet ; sans ticket : illisible
  qr_ancien VARCHAR(500) NULL,                  -- texte du QR scanné (rien si pas d'étiquette)
  ticket_ancien VARCHAR(120) NULL,              -- clé du ticket scanné (« REF|lot-suffixe|colis »)
  reference_ancienne VARCHAR(50) NULL,
  quantite_ancienne INT NULL,
  reference VARCHAR(50) NOT NULL,               -- le ticket final, collé sur le produit
  famille VARCHAR(20) NOT NULL,                 -- bobine, cosse, connecteur (catalogue Articles)
  quantite INT NOT NULL,
  lot VARCHAR(20) NOT NULL,
  colis INT NOT NULL,
  suffixe VARCHAR(10) NOT NULL,
  qr VARCHAR(500) NOT NULL,
  ticket VARCHAR(120) NOT NULL,                 -- clé du ticket final : une seule fois dans tout le magasin
  numero_suivi INT NULL,                        -- n° écrit au marqueur sur le produit, imprimé en gros sur le ticket
  nb_impressions INT NOT NULL DEFAULT 0,
  imprime_le DATETIME NULL,
  utilisateur_id INT NULL,
  date_scan DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_corr_envoi (envoi),
  UNIQUE KEY uq_corr_ticket (ticket),
  UNIQUE KEY uq_corr_suivi (numero_suivi),
  KEY idx_corr_ancien (ticket_ancien),
  KEY idx_corr_reference (reference),
  FOREIGN KEY (utilisateur_id) REFERENCES utilisateurs(id) ON DELETE SET NULL
);
