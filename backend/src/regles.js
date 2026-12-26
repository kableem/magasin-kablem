// Règles de l'application, réglées par l'administrateur (page « Règles » du web ; décision du 2026-12-11).
// Stockées dans la table « parametres » (clé « regles », en JSON) : rien à migrer.
//
// Règle « étiquette non unique » (etiquette_libre) : pendant les essais en parallèle avec l'application du magasin
// (étiquettes manuelles, étiquettes en double), l'étiquette unique (n° de colis + suffixe du lot) est désactivée pour
// les opérations et familles cochées. L'application lit alors seulement la référence, la quantité et le lot :
//   - import (réception) : chaque scan = un colis reçu, même étiquette en double ; au rangement, le prochain colis
//     de cette référence et de ce lot pas encore rangé ;
//   - export (sortie et demandes de la production) : chaque scan = un colis pris, même étiquette en double ;
//     la référence, le lot (FIFO) et l'emplacement restent contrôlés ;
//   - retour WIP P1 : la même étiquette peut revenir sur plusieurs bobines.
// Rien de coché : l'étiquette unique partout (fonctionnement normal).
//
// Règle « rangement libre » (rangement_libre, par famille) : tant que les emplacements de chaque produit ne sont pas
// fixés dans le magasin, l'application ne propose aucun emplacement pour les familles cochées : le magasinier scanne
// l'emplacement de son choix et le produit y est rangé (places bloquées, bloc H et niveaux d'une autre famille acceptés).
// Bobines : zones standard gardées (décision du 2026-12-11) : bobines des imports au niveau 0 des blocs A à D, bobines
// WIP P1 au niveau 0 des blocs E à G ; seule la place dans la zone est au choix. Les règles de capacité restent (6 / 2 / 1 bobines par palette, 10 cosses plates, axiales 12 seules / 6 avec 1 à 5 plates / 3 avec 6 à 10 plates,
// une palette de cartons seule…). Concerne le rangement après réception, le retour WIP P1, « Ranger le magasin »
// et l'inventaire ; la sortie (export) ne change pas. Décochée : les produits hors de leur zone sont signalés.
//
// Règle « WIP : référence seulement » (wip_reference_seule, décision du 2026-12-15, ACTIVE par défaut) : les bobines
// WIP P1 du stock de départ n'ont ni lot ni date fiables. À la sortie (export et demandes de la production), une bobine
// prise sur une place WIP n'est contrôlée que par sa référence (et sa place) : le lot du ticket n'est pas comparé.
// Les bobines WIP sortent toujours en premier (FIFO, rangement.js). Décochée : le lot est contrôlé comme ailleurs.
const db = require('./db');
const { typeAttendu } = require('./rangement');

const OPERATIONS = ['import', 'export', 'wip'];
const FAMILLES = ['bobine', 'cosse', 'carton_cosse', 'connecteur'];
// Retour WIP P1 : seulement des bobines
const FAMILLES_PAR_OPERATION = { import: FAMILLES, export: FAMILLES, wip: ['bobine'] };

const vides = () => ({ etiquette_libre: { import: [], export: [], wip: [] }, rangement_libre: [], wip_reference_seule: true });

// Règles enregistrées, nettoyées (opérations et familles connues seulement)
function nettoyer(brut) {
  const r = vides();
  const libre = brut?.etiquette_libre ?? {};
  for (const op of OPERATIONS) {
    const liste = Array.isArray(libre[op]) ? libre[op] : [];
    r.etiquette_libre[op] = FAMILLES_PAR_OPERATION[op].filter((f) => liste.includes(f));
  }
  const rangement = Array.isArray(brut?.rangement_libre) ? brut.rangement_libre : [];
  r.rangement_libre = FAMILLES.filter((f) => rangement.includes(f));
  r.wip_reference_seule = brut?.wip_reference_seule !== false; // active tant qu'elle n'est pas décochée
  return r;
}

async function lireRegles(connexion = db) {
  const [[ligne]] = await connexion.query("SELECT valeur FROM parametres WHERE cle = 'regles'");
  try {
    return nettoyer(ligne ? JSON.parse(ligne.valeur) : null);
  } catch {
    return vides();
  }
}

// Seules les règles envoyées changent (les autres restent comme elles sont)
async function enregistrerRegles(connexion, regles) {
  const propres = nettoyer({ ...(await lireRegles(connexion)), ...regles });
  await connexion.query(
    "INSERT INTO parametres (cle, valeur) VALUES ('regles', ?) ON DUPLICATE KEY UPDATE valeur = VALUES(valeur)",
    [JSON.stringify(propres)]
  );
  return propres;
}

// L'étiquette unique est-elle désactivée pour cette opération et cette famille ?
async function etiquetteLibre(connexion, operation, famille) {
  if (!famille) return false;
  return (await lireRegles(connexion)).etiquette_libre[operation]?.includes(famille) ?? false;
}

// Familles en rangement libre (liste, vide : rangement normal)
async function rangementLibre(connexion = db) {
  return (await lireRegles(connexion)).rangement_libre;
}

// Bobines WIP P1 : contrôlées par la référence seulement à la sortie ?
async function wipReferenceSeule(connexion = db) {
  return (await lireRegles(connexion)).wip_reference_seule;
}

// Lignes de stock de la sortie : bobines WIP marquées wip_proche si la règle est active (ordre de sortie :
// la place WIP la plus proche de la porte d'abord, rangement.js ordreSortie)
async function marquerWipProche(connexion, lignes) {
  if (!(await wipReferenceSeule(connexion))) return lignes;
  return lignes.map((l) => (l.type === 'bobine' ? { ...l, wip_proche: true } : l));
}

// Famille d'une ligne de stock pour la règle : carton_cosse pour les cosses d'une palette de cartons
const familleDe = (ligne) => typeAttendu(ligne);

// Zone non imposée pour ce produit ? (les bobines gardent toujours leur zone : niveau 0, places WIP pour les retours)
const sansZone = (libres, ligne) => ligne.type !== 'bobine' && libres.includes(familleDe(ligne));

module.exports = {
  OPERATIONS, FAMILLES, FAMILLES_PAR_OPERATION, lireRegles, enregistrerRegles, etiquetteLibre, rangementLibre, wipReferenceSeule, marquerWipProche, familleDe, sansZone,
};
