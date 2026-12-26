-- Migration 065 (décision du 2026-12-26) : rien n'est supprimé, la migration ne fait qu'ajouter.
-- Sortie par sachet, carton SANS ticket de carton de l'application (ancien ticket, pas de ticket) : sur le mobile,
-- « Pas de ticket de carton » ; le magasinier scanne tous les sachets du carton, l'application crée le ticket du carton
-- (pièces = somme des sachets comptés), il l'imprime (page Export du web), le colle, le scanne, puis scanne les sachets
-- servis : chaque sachet met à jour ce ticket. Le stock du magasin est ainsi corrigé avec les vraies pièces du carton.
USE magasin_kablem;

-- Sachets comptés dans un carton (carton_entame_id rempli quand le ticket du carton est créé)
CREATE TABLE IF NOT EXISTS sachets_comptes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  preparation_id INT NOT NULL,                  -- sortie pendant laquelle le carton a été compté
  carton_entame_id INT NULL,                    -- le carton (rien : comptage en cours)
  ticket VARCHAR(120) NULL,                     -- clé du ticket du sachet
  qr VARCHAR(500) NOT NULL,
  reference VARCHAR(50) NOT NULL,
  lot VARCHAR(20) NOT NULL,                     -- lot du ticket, sans le suffixe
  suffixe VARCHAR(10) NULL,
  pieces INT NOT NULL,
  utilisateur_id INT NULL,
  date_scan DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sc_preparation (preparation_id, carton_entame_id),
  KEY idx_sc_carton (carton_entame_id),
  KEY idx_sc_ticket (ticket),
  FOREIGN KEY (preparation_id) REFERENCES preparations_export(id) ON DELETE CASCADE,
  FOREIGN KEY (carton_entame_id) REFERENCES cartons_entames(id) ON DELETE CASCADE,
  FOREIGN KEY (utilisateur_id) REFERENCES utilisateurs(id) ON DELETE SET NULL
);

-- Carton dont les sachets ont été comptés sur le mobile : son ticket (fait ou refait) est à imprimer
ALTER TABLE cartons_entames
  ADD COLUMN compte_le DATETIME NULL,
  ADD COLUMN compte_par INT NULL;

-- Nouveaux résultats de scan : sachet compté dans un carton, ticket du carton créé
ALTER TABLE controles_mobile
  MODIFY resultat ENUM(
    'conforme','ecart_quantite','inconnu','deja_traite','non_recu','import_en_attente',
    'bon_emplacement','faux_emplacement','emplacement_inconnu','ticket_illisible','prelevement_ok','sortie_terminee',
    'mauvais_produit','stock_modifie','preparation_close','emplacement_complet','deplace','deplacement_refuse',
    'correction','carton_ouvert','sachet_compte','carton_compte'
  ) NOT NULL;
