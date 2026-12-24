-- Migration 061 : produits non conformes (décision du 2026-12-24).
-- Sur le mobile, « Produit non conforme » : le magasinier scanne un produit (pointé à l'import et pas encore rangé,
-- ou déjà en stock) et le pose dans une des 3 zones du magasin :
--   NC-CQ     : attente contrôle MP
--   NC-ROUGE  : zone rouge (peut-être non conforme)
--   NC-EXPORT : magasin export
-- Il peut ensuite le passer d'une zone à une autre, ou le remettre dans le magasin (emplacement scanné, sans suggestion,
-- règles du magasin contrôlées). Le produit reste dans la gestion de stock, avec sa zone comme emplacement
-- (table placements), mais il est bloqué pour toutes les sorties et n'est pas compté dans 02_MP.
-- Rien n'est supprimé ni modifié : la migration ne fait qu'ajouter une valeur à deux listes.
USE magasin_kablem;

-- Journal des contrôles du mobile : les opérations « Produit non conforme »
ALTER TABLE controles_mobile
  MODIFY controle ENUM('reception', 'rangement', 'export', 'ranger', 'correction', 'non_conforme') NOT NULL;

-- Historique des emplacements : les mouvements vers une zone non conforme, entre zones, et le retour au magasin
ALTER TABLE mouvements_emplacement
  MODIFY origine ENUM('deplacement', 'plan_import', 'automatique', 'regroupement', 'inventaire', 'suppression_import', 'retour_wip', 'non_conforme') NOT NULL;
