-- Migration 046 : cartons de sachets de connecteurs (décision du 2026-12-01).
-- Cas rare : des connecteurs arrivent en sachets (un ticket vert par sachet), au lieu d'un carton avec son ticket.
-- Sur le mobile, « Sachets » : les sachets scannés entrent dans un carton (une seule référence, lots mélangés
-- possibles), posé sur la palette de connecteurs ; « Terminer le carton » le ferme et le téléphone revient au mode
-- normal. Son étiquette (web) donne la référence, les lots, le nombre de sachets et la quantité totale.
-- À l'export, les sachets sortent un par un avec leur ticket vert (FIFO par lot).
--   cartons.contenu : 'cosse' (cartons de cosses, comme avant) ou 'sachet' (sachets de connecteurs)
-- Rien n'est supprimé : la migration ne fait qu'ajouter.
USE magasin_kablem;

ALTER TABLE cartons
  ADD COLUMN contenu ENUM('cosse', 'sachet') NOT NULL DEFAULT 'cosse' AFTER numero;
