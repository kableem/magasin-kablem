-- Migration 064 (décision du 2026-12-26) : rien n'est supprimé, la migration ne fait qu'ajouter.
--   1. Chaque base retient les migrations déjà faites : une base copiée d'un autre PC (npm run base:restaurer) reçoit
--      ensuite toute seule les migrations qui lui manquent (npm run base:migrer, scripts/migrations.js).
--   2. Cartons de connecteurs déjà entamés dans l'ancienne application : à l'import du stock (fichier Excel), chacun
--      devient un carton entamé de l'application (pièces restantes du fichier) avec un NOUVEAU ticket (même lot, n° de
--      colis 9xxxxx donné par l'application), imprimé depuis la page Export du web et collé sur le carton.
USE magasin_kablem;

CREATE TABLE IF NOT EXISTS migrations_appliquees (
  nom VARCHAR(100) PRIMARY KEY,                 -- nom du fichier, ex. migration-064-migrations-et-cartons-importes.sql
  date_application DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Import du stock qui a créé ce carton entamé (ancienne base) ; rien : carton ouvert sur le mobile
ALTER TABLE cartons_entames
  ADD COLUMN import_id INT NULL AFTER reception_id;
