-- Migration 062 : connecteurs servis par sachet (décision du 2026-12-25).
-- Certains cartons de connecteurs contiennent des sachets : la production est servie par sachet, pas par carton.
-- À la préparation d'une sortie de connecteurs, le magasinier choisit « Carton » (comme avant) ou « Sachet » :
--   - Sachet : emplacement, ticket du carton, puis ticket du sachet pris. Le carton reste au stock avec
--     quantité − pièces du sachet ; son nouveau ticket (même format ACCETTATO, même lot, même n° de colis) est
--     imprimé depuis la page Export du web. Le carton vide quitte le stock.
--   - La quantité demandée compte dans l'unité choisie (« 2 » = 2 cartons ou 2 sachets).
-- Rien n'est supprimé : la migration ne fait qu'ajouter.
USE magasin_kablem;

-- Mode de la sortie, et le carton ouvert par le magasinier (mode sachet)
ALTER TABLE preparations_export
  ADD COLUMN mode ENUM('carton', 'sachet') NOT NULL DEFAULT 'carton' AFTER destination,
  ADD COLUMN carton_ouvert INT NULL AFTER mode;

-- Le carton pris pour un prélèvement en mode sachet
ALTER TABLE preparation_lignes
  ADD COLUMN carton_entame_id INT NULL;

-- Unité de la quantité sortie : colis (comme avant) ou sachets
ALTER TABLE exports
  ADD COLUMN unite ENUM('colis', 'sachet') NOT NULL DEFAULT 'colis' AFTER quantite;

-- Cartons de connecteurs ouverts pour en sortir des sachets
CREATE TABLE IF NOT EXISTS cartons_entames (
  id INT AUTO_INCREMENT PRIMARY KEY,
  ticket VARCHAR(120) NOT NULL,                 -- clé du ticket du carton « REF|lot-suffixe|colis » (ancien et nouveau ticket)
  reference VARCHAR(50) NOT NULL,
  lot VARCHAR(20) NOT NULL,                     -- lot du ticket, sans le suffixe
  suffixe VARCHAR(10) NOT NULL,
  colis INT NOT NULL,
  reception_id INT NULL,                        -- ligne du stock du carton
  emplacement VARCHAR(10) NULL,
  pieces_initiales INT NOT NULL,                -- pièces du ticket quand le carton a été ouvert
  pieces INT NOT NULL,                          -- pièces restantes : la quantité du nouveau ticket
  pieces_imprimees INT NULL,                    -- quantité du dernier ticket imprimé (rien : jamais imprimé)
  qr VARCHAR(500) NOT NULL,                     -- QR du nouveau ticket « référence;quantité;colis;lot;suffixe »
  statut ENUM('en_stock', 'vide', 'sorti') NOT NULL DEFAULT 'en_stock',
  nb_impressions INT NOT NULL DEFAULT 0,
  imprime_le DATETIME NULL,
  utilisateur_id INT NULL,
  date_ouverture DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  date_maj DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ce_ticket (ticket, statut),
  KEY idx_ce_reference (reference, statut),
  FOREIGN KEY (reception_id) REFERENCES receptions(id) ON DELETE SET NULL,
  FOREIGN KEY (utilisateur_id) REFERENCES utilisateurs(id) ON DELETE SET NULL
);

-- Chaque sachet sorti : de quel carton, combien de pièces, pour quelle sortie
CREATE TABLE IF NOT EXISTS sachets_sortis (
  id INT AUTO_INCREMENT PRIMARY KEY,
  preparation_id INT NOT NULL,
  carton_entame_id INT NOT NULL,
  export_id INT NULL,                           -- rempli quand la sortie est terminée
  ticket VARCHAR(120) NULL,                     -- clé du ticket du sachet
  qr VARCHAR(500) NOT NULL,
  pieces INT NOT NULL,
  pieces_carton_avant INT NOT NULL,
  pieces_carton_apres INT NOT NULL,
  utilisateur_id INT NULL,
  date_sortie DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ss_preparation (preparation_id),
  KEY idx_ss_ticket (ticket),
  FOREIGN KEY (preparation_id) REFERENCES preparations_export(id) ON DELETE CASCADE,
  FOREIGN KEY (carton_entame_id) REFERENCES cartons_entames(id) ON DELETE CASCADE,
  FOREIGN KEY (export_id) REFERENCES exports(id) ON DELETE SET NULL,
  FOREIGN KEY (utilisateur_id) REFERENCES utilisateurs(id) ON DELETE SET NULL
);

-- Nouveau résultat de scan : ticket du carton lu, le sachet est attendu
ALTER TABLE controles_mobile
  MODIFY resultat ENUM(
    'conforme','ecart_quantite','inconnu','deja_traite','non_recu','import_en_attente',
    'bon_emplacement','faux_emplacement','emplacement_inconnu','ticket_illisible','prelevement_ok','sortie_terminee',
    'mauvais_produit','stock_modifie','preparation_close','emplacement_complet','deplace','deplacement_refuse',
    'correction','carton_ouvert'
  ) NOT NULL;
