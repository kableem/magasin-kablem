-- Migration 047 : numérotation par famille (décision du 2026-12-01).
-- Les palettes sont numérotées à part pour chaque famille dans un import : palettes de cosses 1, 2, 3… ;
-- palettes de connecteurs 1, 2, 3… ; palettes de bobines 1, 2, 3…. Les cartons aussi : cartons de cosses 1, 2… ;
-- cartons de sachets 1, 2…. Aucune donnée n'est supprimée ni renumérotée : seule la règle d'unicité change
-- (un numéro unique par import ET par famille, au lieu d'un numéro unique par import).
USE magasin_kablem;

-- nouvelle règle d'abord (l'index commence par import_id : il sert aussi à la clé étrangère), puis l'ancienne est retirée
ALTER TABLE palettes_cosses ADD UNIQUE KEY uq_palette_cosses_famille_numero (import_id, famille, numero);
ALTER TABLE palettes_cosses DROP INDEX uq_palette_cosses_numero;

ALTER TABLE cartons ADD UNIQUE KEY uq_carton_contenu_numero (import_id, contenu, numero);
ALTER TABLE cartons DROP INDEX uq_carton_numero;
