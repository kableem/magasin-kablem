-- Migration 045 : palettes de bobines (décision du 2026-12-01).
-- Réception séparée : les bobines se reçoivent sur une palette, comme les cartons de cosses et de connecteurs.
-- La palette s'ouvre seule au 1er ticket de bobine ; le magasinier la termine toujours lui-même (« Terminer la
-- palette »). Une seule taille par palette (6 petites, 2 moyennes ou 1 grande au maximum), références et lots
-- mélangés possibles. Au rangement : le ticket d'une bobine de la palette, puis l'emplacement donné (un emplacement
-- entièrement vide du niveau 0, sinon la zone tampon) : toute la palette entre au stock.
--   palettes_cosses.famille        : 'bobine' en plus de 'cosse' et 'connecteur'
--   palettes_cosses.taille_bobine  : taille des bobines de la palette (fixée par la 1re bobine)
-- Rien n'est supprimé : la migration ne fait qu'ajouter.
USE magasin_kablem;

ALTER TABLE palettes_cosses
  MODIFY COLUMN famille ENUM('cosse', 'connecteur', 'bobine') NULL,
  ADD COLUMN taille_bobine ENUM('grande', 'moyenne', 'petite') NULL AFTER famille;
