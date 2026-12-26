-- Migration 063 : index pour garder l'application rapide avec des mois d'historique (2026-12-26).
-- Les scans du mobile (controles_mobile) grossissent de plusieurs milliers de lignes par jour. Sans ces index, les pages
-- Journal, Import, Ranger, Gestion de stock et Export relisaient toute la table (plusieurs secondes après 6 mois).
-- Un index ne change aucun résultat : MySQL lit seulement les lignes utiles, dans le bon ordre.
-- Rien n'est supprimé : la migration ne fait qu'ajouter.
USE magasin_kablem;

ALTER TABLE controles_mobile
  -- colis reçus et rangés d'une ligne d'import, avec leurs pièces (pages Import, Gestion de stock, Export)
  ADD INDEX idx_controle_reception_detail (reception_id, controle, resultat, ticket, quantite_ticket, pieces),
  -- journal des contrôles : dans l'ordre du journal (date puis id), avec toutes les colonnes des filtres (résultat,
  -- matricule, contrôle, saisie manuelle, référence) : liste page par page, total et compteurs lus dans l'index seul
  ADD INDEX idx_controle_journal (date_controle, id, resultat, utilisateur_id, controle, saisie_manuelle, reference),
  -- un type de contrôle et son résultat sur une période (Ranger le magasin : refus, chiffres de chaque personne ;
  -- produits inconnus scannés à la réception)
  ADD INDEX idx_controle_type_resultat (controle, resultat, date_controle, utilisateur_id),
  -- produits scannés pendant la réception d'un import (hors import, anomalies)
  ADD INDEX idx_controle_import (import_id, controle, resultat, reference, lot);

-- historique des emplacements par origine et par date (Ranger le magasin, historique du stock)
ALTER TABLE mouvements_emplacement
  ADD INDEX idx_mouvement_origine_date (origine, date_mouvement);
