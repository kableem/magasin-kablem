-- Migration 053 : retour des bobines de la production au magasin, en WIP P1 (décision du 2026-12-09).
-- Une bobine sortie (export, demande, ou sortie avant l'application) peut revenir entamée : sur le mobile
-- (« Retour WIP P1 »), le magasinier scanne son ticket vert et écrit la quantité restante ; par palette (comme
-- l'import : une seule taille, 6 petites / 2 moyennes / 1 grande) ou bobine séparée (sur une palette WIP qui a de la
-- place, sinon une place vide). L'application donne l'emplacement (niveau 0 des blocs E, F, G) et lui seul est accepté.
-- Rien n'est supprimé : la migration ne fait qu'ajouter une table et une origine d'historique.
USE magasin_kablem;

ALTER TABLE mouvements_emplacement
  MODIFY origine ENUM('deplacement', 'plan_import', 'automatique', 'regroupement', 'inventaire', 'suppression_import', 'retour_wip') NOT NULL;

CREATE TABLE IF NOT EXISTS retours_wip (
  id INT AUTO_INCREMENT PRIMARY KEY,
  envoi CHAR(36) NOT NULL,                     -- un rangement du téléphone (rejoué sans doublon)
  mode ENUM('palette', 'separee') NOT NULL,
  ticket VARCHAR(80) NULL,                     -- identifiant du colis (« REF|lot-suffixe|n° »)
  qr VARCHAR(500) NOT NULL,
  reference VARCHAR(50) NOT NULL,
  lot VARCHAR(50) NOT NULL,
  pieces INT NOT NULL,                         -- quantité restante écrite par le magasinier
  sortie_connue TINYINT(1) NOT NULL DEFAULT 0, -- l'application avait vu sortir ce colis
  emplacement VARCHAR(10) NOT NULL,
  reception_id INT NULL,
  utilisateur_id INT NULL,
  date_retour DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_retour_envoi (envoi),
  KEY idx_retour_ticket (ticket),
  FOREIGN KEY (reception_id) REFERENCES receptions(id) ON DELETE SET NULL,
  FOREIGN KEY (utilisateur_id) REFERENCES utilisateurs(id) ON DELETE SET NULL
);
