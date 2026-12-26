// Moteur de rangement du magasin (règles définies avec le magasinier).
//
// Plan : blocs A à H, niveaux 0-4 (voir plan.js). La porte de sortie vers la production
// est dans le mur du fond, dans l'allée entre D et E.
// Zone tampon : places T01, T02… au sol devant les blocs A et B (nombre réglable).
//
// Règles :
//  - Niveau 0 = bobines ; niveaux 1-2 (et 1-3 du bloc E) = cosses séparées (arrivées séparées, ou restes d'un carton
//    ouvert à l'export) ; niveaux du haut (3-4, et 4-5 du bloc E) = connecteurs et palettes de cartons de cosses neufs
//    (décision du 2026-11-12). Une palette de cartons de cosses est seule sur son emplacement.
//  - Quantité N sur une ligne = N produits identiques, rangés un par un.
//  - 1 emplacement (ou place tampon) = 1 palette : 1 grande bobine, 2 moyennes ou 6 petites
//    (une seule taille par palette, références différentes autorisées) ;
//    cosses (références différentes autorisées) : 10 plates au maximum ; axiales sur la même palette (décision du
//    2026-12-25) : 12 sur une palette de cosses axiales seules, 6 avec 1 à 5 cosses plates, 3 avec 6 à 10 plates ;
//    connecteurs (règle provisoire, en attendant les palettes de connecteurs) : un emplacement reçoit les cartons
//    d'une seule référence et d'un seul lot, sans limite de nombre ; plus aucun calcul de volume ni de poids.
//  - Choix de l'emplacement, dans cet ordre :
//      1. palette non pleine, même référence et même lot
//      2. palette non pleine, même référence
//      3. palette non pleine compatible (bobine de même taille, cosse, connecteur), autre référence
//      4. emplacement vide le plus proche des bobines de la même référence
//         (à égalité, derrière l'ancien lot : l'ancien reste plus près de la sortie)
//      5. sinon, emplacement vide le plus proche de la sortie
//      6. zone tampon (plus de place à son niveau) : palette commencée compatible, sinon place vide
//      7. aucune place, même en zone tampon : le produit ne peut pas être rangé
//  - Connecteurs : règles 1 et 5 d'abord au niveau 3, puis aux niveaux de l'élévateur (4, et 5 du bloc E)
//    seulement si aucune place ne convient au niveau 3 ; ensuite zone tampon.

const { TOUS, lireCode, typeEmplacement, EMPLACEMENTS_BLOQUES, estPlaceWip, accepteFamille, FAMILLES_MIXTES } = require('./plan');

// Niveaux de chaque type (bloc E : le niveau 3 est aussi pour les cosses)
// cosses séparées : blocs D et E seulement ; carton_cosse : niveau 1 des blocs A, B, C et F (2026-12-24)
const NIVEAUX_PAR_TYPE = { bobine: [0], cosse: [1, 2, 3], carton_cosse: [1], connecteur: [3, 4, 5] }; // 5 : bloc E seulement
const LIBELLE_NIVEAUX = {
  bobine: 'niveau 0',
  cosse: 'niveaux 1 et 2 des blocs D et E (3 du bloc E, rangée A9 à A1 du bloc D au niveau 3), ou blocs G et H',
  carton_cosse: 'niveau 1 des blocs A, B, C et F, ou blocs G et H',
  connecteur: 'niveaux 3 et 4 (4 et 5 du bloc E et de la façade A du bloc D), ou blocs G et H',
};
// Une palette de cartons de cosses se range en haut, avec les connecteurs ; une cosse séparée en bas
// bobine_wip : bobine WIP P1 posée sur une place WIP (session « Gestion de stock », 2026-12-25)
const typeAttendu = (l) => (l.type === 'cosse' && l.palette_cosses_id ? 'carton_cosse' : l.type === 'bobine' && l.bobine_wip ? 'bobine_wip' : l.type);
// « se range au niveau 0 », « se range aux niveaux 1 et 2 »
const AU_NIVEAU = {
  bobine: 'au niveau 0',
  cosse: 'aux niveaux 1 et 2 des blocs D et E (3 du bloc E, rangée A9 à A1 du bloc D au niveau 3), ou aux blocs G et H',
  carton_cosse: 'au niveau 1 des blocs A, B, C et F, ou aux blocs G et H',
  connecteur: 'aux niveaux 3 et 4 (4 et 5 du bloc E et de la façade A du bloc D), ou aux blocs G et H',
};
const BOBINES_PAR_PALETTE = { grande: 1, moyenne: 2, petite: 6 };
const COSSES_PAR_PALETTE = 10; // cosses plates
// Cosses axiales (petites), sur la même palette que les plates (décision du 2026-12-25) : leur maximum dépend du nombre
// de cosses plates de la palette : aucune plate = 12 axiales ; 1 à 5 plates = 6 axiales ; 6 à 10 plates = 3 axiales.
// Dans les deux sens : une palette de 7 axiales ne prend aucune plate, une palette de 4 à 6 axiales pas de 6e plate.
const COSSES_AXIALES_SEULES = 12;
const COSSES_AXIALES_PEU_DE_PLATES = 6;
const COSSES_AXIALES_AVEC_PLATES = 3;
const PLATES_POUR_6_AXIALES = 5;
const estAxiale = (l) => l.type === 'cosse' && l.type_cosse === 'axiale';
const maxAxiales = (plates) => (plates <= 0 ? COSSES_AXIALES_SEULES : plates <= PLATES_POUR_6_AXIALES ? COSSES_AXIALES_PEU_DE_PLATES : COSSES_AXIALES_AVEC_PLATES);
const cossesAcceptees = (plates, axiales) => plates <= COSSES_PAR_PALETTE && axiales <= maxAxiales(plates);
// « une palette de cosses axiales seules en contient au maximum 12 », « avec 1 à 5 cosses plates… 6 »…
const texteMaxAxiales = (plates) => (plates <= 0
  ? `une palette de cosses axiales seules en contient au maximum ${COSSES_AXIALES_SEULES}`
  : plates <= PLATES_POUR_6_AXIALES
    ? `avec 1 à ${PLATES_POUR_6_AXIALES} cosses plates, une palette en contient au maximum ${COSSES_AXIALES_PEU_DE_PLATES}`
    : `avec ${PLATES_POUR_6_AXIALES + 1} à ${COSSES_PAR_PALETTE} cosses plates, une palette en contient au maximum ${COSSES_AXIALES_AVEC_PLATES}`);
const plurielPlates = (n) => `${n} cosse${n > 1 ? 's' : ''} plate${n > 1 ? 's' : ''}`;

// Cosses séparées d'une palette : nombre de plates et d'axiales
function compterCosses(lignes) {
  let plates = 0;
  let axiales = 0;
  for (const l of lignes) {
    if (l.type !== 'cosse') continue;
    const n = Number(l.quantite ?? 1);
    if (estAxiale(l)) axiales += n;
    else plates += n;
  }
  return { plates, axiales };
}

// Une cosse séparée de plus (ligne) sur une palette qui contient déjà « occupants » : message de refus, ou null.
// ici : « D100 », ou un texte (« Cet emplacement »)
function refusCosses(ici, occupants, ligne) {
  const { plates, axiales } = compterCosses(occupants);
  const p = plates + (estAxiale(ligne) ? 0 : 1);
  const a = axiales + (estAxiale(ligne) ? 1 : 0);
  if (cossesAcceptees(p, a)) return null;
  if (estAxiale(ligne)) return `${ici} est plein pour les cosses axiales : ${texteMaxAxiales(plates)}`;
  if (p > COSSES_PAR_PALETTE) return `${ici} est plein : une palette contient au maximum ${COSSES_PAR_PALETTE} cosses plates`;
  return `${ici} a ${axiales} cosses axiales : une palette avec ${plurielPlates(p)} en prend au maximum ${maxAxiales(p)}, la cosse plate n'y va pas`;
}
const LIBELLE_TAILLE = { grande: 'grande bobine', moyenne: 'bobines moyennes', petite: 'petites bobines' };

const TAMPON_MAX = 99;

const REGLES = {
  1: 'Palette commencée : même référence et même lot',
  2: 'Palette commencée : même référence',
  3: 'Palette commencée : même taille de bobine',
  '3c': 'Palette de cosses commencée : autre référence',
  4: 'Emplacement vide près de la même référence',
  5: 'Emplacement vide le plus proche de la sortie',
  6: 'Zone tampon : plus de place libre à son niveau',
  7: 'Aucune place libre, même en zone tampon',
};

// ---------- Zone tampon ----------

function codeTampon(n) {
  return `T${String(n).padStart(2, '0')}`;
}

function estTampon(code) {
  return /^T\d{2}$/.test(code || '');
}

function placesTampon(capacite) {
  return Array.from({ length: capacite }, (_, i) => codeTampon(i + 1));
}

// ---------- Plan et distances ----------

// Code valide : emplacement de rayonnage, ou place tampon existante
function emplacementValide(code, capaciteTampon) {
  if (estTampon(code)) {
    const n = Number(code.slice(1));
    return n >= 1 && n <= capaciteTampon;
  }
  return lireCode(code) !== null;
}

// Distance à pied depuis la porte, en nombre d'emplacements (≈ 1,3 m chacun) :
// dans l'allée de la porte on avance depuis le mur ; pour les autres allées on longe
// le bout ouvert puis on entre dans l'allée (fermée par le mur du fond).
const ECART_ENTRE_ALLEES = 6.4; // largeur d'un bloc + allée, en emplacements
// Distances calculées une fois pour tout le plan (le moteur les lit des milliers de fois par plan de rangement)
let distancesDuPlan = null; // code → distance
function distance(code) {
  distancesDuPlan ??= new Map(TOUS.map((c) => [c, distanceCalculee(c)]));
  return distancesDuPlan.get(code) ?? Infinity; // code inconnu (ou place tampon) : Infinity
}
function distanceCalculee(code) {
  const e = lireCode(code);
  if (!e) return Infinity;
  if (e.allee === 0) return e.position;
  return 10 + e.allee * ECART_ENTRE_ALLEES + (10 - e.position);
}

// À distance égale de la porte : D, C, B, A (comme avant), puis E, F, G, H ; puis numéro croissant
const ORDRE_BLOCS = 'DCBAEFGH';
const ordreBloc = (a, b) => ORDRE_BLOCS.indexOf(a[0]) - ORDRE_BLOCS.indexOf(b[0]);

// Listes d'emplacements triées : le plan ne change pas pendant que le serveur tourne, chaque liste est calculée une
// fois puis copiée à chaque appel (le moteur les demande pour chaque produit à ranger)
const listesTriees = new Map(); // niveau → type → liste
function emplacementsParProximite(niveau, type = null) {
  const parType = listesTriees.get(niveau) ?? listesTriees.set(niveau, new Map()).get(niveau);
  if (!parType.has(type)) {
    parType.set(type, TOUS.filter((c) => Number(c[1]) === niveau && (!type || typeEmplacement(c) === type))
      .sort((a, b) => distance(a) - distance(b) || ordreBloc(a, b) || a.localeCompare(b)));
  }
  return [...parType.get(type)];
}

// Cosses : tous leurs niveaux forment une seule réserve, classée par distance depuis la porte.
// On remplit colonne par colonne (D100, D200, D101, D201…) ; à même distance, le niveau le plus bas d'abord.
let listeCosses = null;
function emplacementsCosses() {
  listeCosses ??= TOUS.filter((c) => typeEmplacement(c) === 'cosse').sort(
    (a, b) => distance(a) - distance(b) || a[1] - b[1] || ordreBloc(a, b) || a.localeCompare(b)
  );
  return [...listeCosses];
}

// Places mixtes des blocs G et H (2026-12-23/24, niveaux 1, 2 et 4) : cosses, cartons de cosses ou connecteurs ; prises en dernier,
// du niveau le plus bas au plus haut, puis de la plus proche à la plus loin de la porte
let listeMixtes = null;
function emplacementsMixtes() {
  listeMixtes ??= TOUS.filter((c) => typeEmplacement(c) === 'mixte').sort((a, b) => a[1] - b[1] || distance(a) - distance(b) || a.localeCompare(b));
  return [...listeMixtes];
}
const mixtesPour = (type) => (FAMILLES_MIXTES.includes(type) ? emplacementsMixtes() : []);

// Niveaux du haut (connecteurs et palettes de connecteurs) : le niveau 3 d'abord, puis l'élévateur (4, et 5 du bloc E),
// puis les places mixtes des blocs G et H
function emplacementsHaut() {
  return [...emplacementsParProximite(3, 'connecteur'), ...emplacementsParProximite(4, 'connecteur'), ...emplacementsParProximite(5, 'connecteur'), ...emplacementsMixtes()];
}

// Emplacements d'un type de produit, dans l'ordre où on les remplit (places mixtes des blocs G et H à la fin)
function emplacementsDuType(type) {
  return [...emplacementsDuTypeSeul(type), ...mixtesPour(type)];
}
function emplacementsDuTypeSeul(type) {
  if (type === 'cosse') return emplacementsCosses();
  return NIVEAUX_PAR_TYPE[type].flatMap((n) => emplacementsParProximite(n, type));
}

// ---------- Palettes ----------

function capacite(ligne) {
  // Palette de réception posée entière : elle ne va que sur un emplacement entièrement vide
  if (ligne.palette_entiere) return 1;
  if (ligne.palette_cosses_id) return Infinity; // palette de cartons de cosses : seule sur son emplacement, sans limite
  if (ligne.type === 'bobine') return BOBINES_PAR_PALETTE[ligne.taille_bobine] || 1;
  // cosses séparées : plates ou axiales seules (avec les deux, voir cossesAcceptees)
  if (ligne.type === 'cosse') return estAxiale(ligne) ? COSSES_AXIALES_SEULES : COSSES_PAR_PALETTE;
  return Infinity; // connecteurs : pas de limite (règle provisoire : une seule référence et un seul lot par emplacement)
}

// Deux lignes peuvent partager une palette : bobines de même taille, cosses entre elles
// (plates et axiales ensemble), connecteurs entre eux

function peutPartager(a, b) {
  // Une palette de cosses (cartons et cosses séparées) est seule sur son emplacement : rien ne s'y ajoute
  if ((a.palette_cosses_id ?? null) !== (b.palette_cosses_id ?? null)) return false;
  if (a.type === 'bobine' && b.type === 'bobine') return a.taille_bobine === b.taille_bobine;
  // connecteurs (provisoire) : seulement la même référence et le même lot ; sur une même palette de connecteurs,
  // références et lots mélangés (2026-12-25)
  if (a.type === 'connecteur' && b.type === 'connecteur') {
    if (a.palette_cosses_id && a.palette_cosses_id === b.palette_cosses_id) return true;
    return String(a.reference).toUpperCase() === String(b.reference).toUpperCase() && String(a.lot) === String(b.lot);
  }
  return a.type === b.type && a.type !== 'bobine';
}

// Lot pour le FIFO (décision du 2026-12-25) : sans le suffixe qui rend l'étiquette unique (« 202698008-1 » et
// « 202698008-2 » = le lot 202698008) ; lot double « 202616162-3/202616333-3 » : le plus petit des deux.
function lotFifo(lot) {
  const morceaux = String(lot ?? '').split('/').map((x) => x.trim().replace(/-\d{1,4}$/, '')).filter(Boolean);
  return morceaux.sort(comparerNumeros)[0] ?? '';
}

// FIFO : le plus petit lot (sans suffixe) d'abord ; même lot = égalité (la date de réception décide ensuite)
function comparerLots(a, b) {
  return comparerNumeros(lotFifo(a), lotFifo(b));
}

// Lots comparés comme des nombres (et non comme du texte) ; lots non numériques à la fin
function comparerNumeros(a, b) {
  const numA = /^\d+$/.test(a);
  const numB = /^\d+$/.test(b);
  if (numA && numB) {
    const x = a.replace(/^0+(?=\d)/, '');
    const y = b.replace(/^0+(?=\d)/, '');
    return x.length - y.length || (x < y ? -1 : x > y ? 1 : 0);
  }
  if (numA !== numB) return numA ? -1 : 1;
  return a.localeCompare(b, 'fr', { numeric: true });
}

// Ordre FIFO : plus petit lot (sans suffixe), puis réception la plus ancienne
function ordreFifo(a, b) {
  return (
    comparerLots(a.lot, b.lot) ||
    ((a.date_reception || '') < (b.date_reception || '') ? -1 : (a.date_reception || '') > (b.date_reception || '') ? 1 : 0) ||
    a.id - b.id
  );
}

// ---------- Plan de rangement ----------
//
// Une ligne de stock de quantité N représente N produits identiques (même référence, même lot,
// même date de réception). Le moteur range ces produits UN PAR UN (« unités ») :
// une bobine = une unité ; une palette de cosses ou de connecteurs = une unité.
// Le résultat est regroupé par emplacement : [{ id: ligne, emplacement, quantite, regle, motif }].

// Déplie des lignes en unités (une par produit) ; garde l'emplacement si la ligne est déjà rangée
function deplier(lignes) {
  const unites = [];
  for (const l of lignes) {
    const n = Number(l.quantite ?? 1);
    for (let k = 0; k < n; k++) unites.push({ ...l, quantite: 1 });
  }
  return unites;
}

// Contenu (en unités) de chaque emplacement et place tampon
function etatMagasin(lignesRangees) {
  const contenu = new Map(); // code -> unités
  for (const u of deplier(lignesRangees.filter((l) => l.emplacement))) {
    const ici = contenu.get(u.emplacement);
    if (ici) ici.push(u);
    else contenu.set(u.emplacement, [u]);
  }
  return contenu;
}

function placeLibre(unite, occupants) {
  if (occupants.length && !occupants.every((o) => peutPartager(o, unite))) return false;
  // cosses séparées : plates et axiales ensemble (12, 6 ou 3 axiales selon le nombre de plates)
  if (unite.type === 'cosse' && !unite.palette_cosses_id && !unite.palette_entiere) return !refusCosses('', occupants, unite);
  return occupants.length < capacite(unite);
}

// Références et lots présents sur une palette (référence → lots). Le tableau des occupants d'un emplacement n'est jamais
// modifié après sa création (poser et verifierPlan en créent un nouveau) : son résumé est gardé tant qu'il existe.
const resumes = new WeakMap();
function resumePalette(occupants) {
  let r = resumes.get(occupants);
  if (!r) {
    r = new Map();
    for (const x of occupants) (r.get(x.reference) ?? r.set(x.reference, new Set()).get(x.reference)).add(x.lot);
    resumes.set(occupants, r);
  }
  return r;
}

// Règles 1 à 5 parmi des emplacements candidats ; null si aucun ne convient
function chercherEnRayon(unite, contenu, candidats) {
  const occ = (c) => contenu.get(c) ?? [];

  // Règles 1 à 3 : compléter une palette déjà commencée compatible, avec de la place restante :
  //   1 = la première (dans l'ordre des candidats) qui a la même référence et le même lot, sinon
  //   2 = la première qui a la même référence, sinon 3 = la première tout court.
  // Un seul passage ; placeLibre (le contrôle coûteux) n'est fait que sur une palette qui peut encore changer le choix.
  let r1 = null;
  let r2 = null;
  let r3 = null;
  for (const c of candidats) {
    const o = occ(c);
    if (!o.length) continue;
    const lots = resumePalette(o).get(unite.reference);
    const t2 = lots !== undefined; // même référence
    const t1 = t2 && lots.has(unite.lot); // même référence et même lot
    if (!(t1 || (t2 && r2 === null) || r3 === null)) continue;
    if (!placeLibre(unite, o)) continue;
    if (t1) {
      r1 = c;
      break; // règle 1 : rien ne passe avant
    }
    if (t2 && r2 === null) r2 = c;
    if (r3 === null) r3 = c;
  }
  for (const [regle, code] of [[1, r1], [2, r2], [3, r3]]) {
    if (code) {
      const choix = poser(unite, code, regle, contenu);
      if (regle === 3 && unite.type === 'cosse') choix.motif = REGLES['3c'];
      return choix;
    }
  }

  // Règle 4 : emplacement vide près des palettes de la même référence (parmi les mêmes candidats).
  // Une place vide accepte l'unité ou non quel que soit son code : le contrôle est fait une fois.
  const vides = placeLibre(unite, []) ? candidats.filter((c) => !occ(c).length) : [];
  if (!vides.length) return null; // règles 4 et 5 : il faut une place vide
  const dansCandidats = new Set(candidats);
  const memeReference = [];
  for (const [c, o] of contenu) if (dansCandidats.has(c) && o.length && resumePalette(o).has(unite.reference)) memeReference.push(distance(c));
  if (memeReference.length) {
    const ecarts = new Map(vides.map((c) => [c, Math.min(...memeReference.map((d) => Math.abs(distance(c) - d)))]));
    // À écart égal : le plus loin de la porte, pour que l'ancien lot (sorti en premier) reste devant
    const code = [...vides].sort((a, b) => ecarts.get(a) - ecarts.get(b) || distance(b) - distance(a))[0];
    return poser(unite, code, 4, contenu);
  }

  // Règle 5 : emplacement vide le plus proche de la sortie
  if (vides.length) return poser(unite, vides[0], 5, contenu);
  return null;
}

// Choisit l'emplacement d'une unité et met à jour l'état du magasin.
// capaciteTampon = 0 : pas de zone tampon (l'unité reste sans place si le rayonnage est plein).
function choisirEmplacement(unite, contenu, capaciteTampon) {
  // Connecteurs : niveau 3 d'abord ; le niveau 4 (élévateur) seulement s'il ne reste rien au niveau 3.
  // Cosses, cartons de cosses, connecteurs : les places mixtes des blocs G et H en dernier recours (2026-12-23)
  const type = typeAttendu(unite);
  const passes = [
    ...(type === 'connecteur'
      ? [emplacementsParProximite(3, 'connecteur'), [...emplacementsParProximite(4, 'connecteur'), ...emplacementsParProximite(5, 'connecteur')]]
      : [emplacementsDuTypeSeul(type)]),
    mixtesPour(type),
  ].filter((p) => p.length);
  for (const candidats of passes) {
    const choix = chercherEnRayon(unite, contenu, candidats);
    if (choix) return choix;
  }

  // Règle 6 : zone tampon (palette commencée compatible, sinon place vide)
  const tampon = placesTampon(capaciteTampon);
  const code =
    tampon.find((c) => (contenu.get(c) ?? []).length && placeLibre(unite, contenu.get(c))) ??
    tampon.find((c) => !(contenu.get(c) ?? []).length && placeLibre(unite, []));
  if (code) return poser(unite, code, 6, contenu);

  // Règle 7 : aucune place
  return { id: unite.id, emplacement: null, regle: 7, motif: REGLES[7] };
}

function poser(unite, code, regle, contenu) {
  contenu.set(code, [...(contenu.get(code) ?? []), { ...unite, emplacement: code }]);
  return { id: unite.id, emplacement: code, regle, motif: REGLES[regle] };
}

// Regroupe les choix unité par unité en { id, emplacement, quantite } (ordre conservé)
function regrouper(choix) {
  const groupes = [];
  const index = new Map();
  for (const c of choix) {
    const cle = c.id + '|' + c.emplacement;
    if (index.has(cle)) groupes[index.get(cle)].quantite++;
    else {
      index.set(cle, groupes.length);
      groupes.push({ ...c, quantite: 1 });
    }
  }
  return groupes;
}

// Propose les emplacements des lignes à ranger (chaque unité suit les règles).
// lignesARanger : traitées par référence puis lot croissant (les produits d'une même
// référence restent ensemble), ou en FIFO strict (ordre: 'fifo').
// lignesRangees : stock déjà en place (rayonnages et zone tampon), avec emplacement et quantité.
function proposerPlan(
  lignesARanger,
  lignesRangees,
  { ordre = 'reference', capaciteTampon = 0 } = {}
) {
  const contenu = etatMagasin(lignesRangees);
  const tri =
    ordre === 'fifo'
      ? (a, b) => ordreFifo(a, b)
      : (a, b) => a.reference.localeCompare(b.reference, 'fr', { numeric: true }) || ordreFifo(a, b);
  const unites = deplier([...lignesARanger].sort(tri));
  return regrouper(unites.map((u) => choisirEmplacement(u, contenu, capaciteTampon)));
}

// Vérifie un plan [{ id, emplacement, quantite }] (éventuellement modifié par l'administrateur) :
// chaque ligne doit être entièrement rangée, et chaque unité respecter les règles.
// Renvoie un message d'erreur ou null.
// libres : familles en « rangement libre » (page Règles) : pour elles, places bloquées, places WIP et niveaux
// d'une autre famille acceptés ; partage et capacité des palettes toujours contrôlés.
function verifierPlan(plan, lignesARanger, lignesRangees, capaciteTampon, { libres = [] } = {}) {
  const parId = new Map(lignesARanger.map((l) => [l.id, l]));
  const contenu = etatMagasin(lignesRangees);
  const totaux = new Map();
  for (const { id, emplacement, quantite } of plan) {
    const ligne = parId.get(id);
    if (!ligne) return 'Ligne ' + id + ' introuvable';
    const n = Number(quantite ?? 1);
    if (!Number.isInteger(n) || n <= 0) return 'Quantité invalide pour ' + ligne.reference;
    totaux.set(id, (totaux.get(id) ?? 0) + n);
    if (!emplacement) {
      return `Aucune place pour ${n} × ${ligne.reference} (lot ${ligne.lot}) : la zone tampon est pleine. Augmentez sa capacité ou libérez des places.`;
    }
    if (!emplacementValide(emplacement, capaciteTampon)) {
      return estTampon(emplacement)
        ? `La place ${emplacement} n'existe pas : la zone tampon a ${capaciteTampon} place(s)`
        : `L'emplacement ${emplacement} n'existe pas dans le magasin`;
    }
    const e = lireCode(emplacement);
    const libre = ligne.type !== 'bobine' && libres.includes(typeAttendu(ligne)); // bobines : zone standard gardée
    if (e && !libre && typeEmplacement(emplacement) === 'bloque') {
      return `On ne pose rien en ${emplacement} : ${EMPLACEMENTS_BLOQUES.get(emplacement)}`;
    }
    if (e && !libre && typeEmplacement(emplacement) === 'bobine_wip' && !ligne.bobine_wip) {
      return `${emplacement} (bloc ${e.bloc}, niveau 0) sert aux bobines WIP P1 : les bobines des imports vont dans les blocs A à D`;
    }
    if (e && !libre && !accepteFamille(emplacement, typeAttendu(ligne))) {
      if (ligne.type === 'cosse' && ligne.palette_cosses_id) {
        return `Une palette de cartons de cosses se range ${AU_NIVEAU.carton_cosse}, pas en ${emplacement}`;
      }
      if (ligne.type === 'cosse') return `Les cosses séparées se rangent ${AU_NIVEAU.cosse}, pas en ${emplacement}`;
      return `${ligne.reference} (${ligne.type}) se range ${AU_NIVEAU[ligne.type]}, pas en ${emplacement}`;
    }
    for (let k = 0; k < n; k++) {
      const occ = contenu.get(emplacement) ?? [];
      if (occ.length && !occ.every((o) => peutPartager(o, ligne))) {
        if (occ.some((o) => o.palette_cosses_id)) return `${emplacement} contient une palette de cosses (${occ[0].reference}${occ.length > 1 ? '…' : ''}) : on n'y ajoute rien`;
        return `${emplacement} contient déjà ${occ[0].reference} : impossible d'y mettre ${ligne.reference}`;
      }
      if (ligne.type === 'cosse' && !ligne.palette_cosses_id && !ligne.palette_entiere) {
        const refus = refusCosses(emplacement, occ, ligne);
        if (refus) return refus;
      } else if (ligne.type !== 'connecteur' && occ.length >= capacite(ligne)) {
        if (ligne.type === 'bobine') {
          return `${emplacement} est plein : une palette contient au maximum ${capacite(ligne)} ${LIBELLE_TAILLE[ligne.taille_bobine]}`;
        }
        return `${emplacement} est plein : une palette entière ne va que sur un emplacement vide`;
      }
      contenu.set(emplacement, [...occ, { ...ligne, quantite: 1, emplacement }]);
    }
  }
  for (const l of lignesARanger) {
    const placees = totaux.get(l.id) ?? 0;
    const attendu = Number(l.quantite ?? 1);
    if (placees !== attendu) return `${l.reference} (lot ${l.lot}) : ${placees} rangé(s) sur ${attendu}`;
  }
  return null;
}

// ---------- Sortie vers la production (export) ----------
//
// Le FIFO est obligatoire : le magasinier ne choisit ni le lot ni l'emplacement.
// Ordre des produits pris pour une référence :
//   1. plus petit lot, sans le suffixe de l'étiquette (« 202698008-1 » = lot 202698008), puis réception la plus
//      ancienne (FIFO) ;
//   2. même lot et même date = produits identiques : d'abord les produits non rangés et ceux de la
//      zone tampon (libère le tampon), puis la palette la moins remplie, toutes références comprises
//      (elle se vide et libère sa place), puis l'emplacement le plus proche de la porte.
// remplissage : emplacement -> nombre total de produits sur la palette.
// Bobines WIP P1 (niveau 0 des blocs E à G) : toujours en premier, avant le FIFO des autres emplacements.
// Règle « WIP : référence seulement » active (lignes marquées wip_proche, voir regles.js) : entre deux bobines WIP,
// la place la plus proche de la porte d'abord, sans regarder le lot ni la date (décision du 2026-12-15).
function ordreSortie(a, b, remplissage = new Map()) {
  const groupe = (l) => (!l.emplacement ? 0 : estTampon(l.emplacement) ? 1 : 2);
  const plein = (l) => remplissage.get(l.emplacement) ?? l.quantite;
  const wip = (l) => (l.emplacement && estPlaceWip(l.emplacement) ? 0 : 1);
  const proche = (l) => !!l.wip_proche && wip(l) === 0;
  // bobines WIP : la plus entamée d'abord (niveau 1, puis 2, puis 3 ; niveau inconnu à la fin), décision du 2026-12-16
  const niveau = (l) => (wip(l) === 0 && l.niveau_min != null ? Number(l.niveau_min) : 9);
  return (
    wip(a) - wip(b) ||
    niveau(a) - niveau(b) ||
    (proche(a) && proche(b) ? distance(a.emplacement) - distance(b.emplacement) : 0) ||
    comparerLots(a.lot, b.lot) ||
    ((a.date_reception || '') < (b.date_reception || '') ? -1 : (a.date_reception || '') > (b.date_reception || '') ? 1 : 0) ||
    // même lot, même date : les cosses séparées d'abord (on n'ouvre un carton neuf que s'il le faut)
    (a.palette_cosses_id ? 1 : 0) - (b.palette_cosses_id ? 1 : 0) ||
    groupe(a) - groupe(b) ||
    plein(a) - plein(b) ||
    distance(a.emplacement) - distance(b.emplacement) ||
    (a.reception_id ?? 0) - (b.reception_id ?? 0) ||
    a.id - b.id
  );
}

// Lignes de stock d'une référence (placements) -> prélèvements [{ ligne, quantite }] pour sortir `quantite`.
// tousLesProduits : tout le stock, pour connaître le remplissage réel de chaque palette.
// Renvoie null si le stock de la référence est insuffisant.
function planSortie(lignes, quantite, tousLesProduits = lignes) {
  const remplissage = new Map();
  for (const l of tousLesProduits) {
    if (l.emplacement) remplissage.set(l.emplacement, (remplissage.get(l.emplacement) ?? 0) + l.quantite);
  }
  const prelevements = [];
  let reste = quantite;
  for (const l of [...lignes].sort((a, b) => ordreSortie(a, b, remplissage))) {
    if (reste <= 0) break;
    const q = Math.min(reste, l.quantite);
    prelevements.push({ ligne: l, quantite: q });
    reste -= q;
  }
  return reste > 0 ? null : prelevements;
}

module.exports = {
  REGLES,
  TAMPON_MAX,
  NIVEAUX_PAR_TYPE,
  LIBELLE_NIVEAUX,
  AU_NIVEAU,
  LIBELLE_TAILLE,
  COSSES_PAR_PALETTE,
  COSSES_AXIALES_SEULES,
  COSSES_AXIALES_PEU_DE_PLATES,
  COSSES_AXIALES_AVEC_PLATES,
  PLATES_POUR_6_AXIALES,
  estAxiale,
  maxAxiales,
  cossesAcceptees,
  texteMaxAxiales,
  compterCosses,
  refusCosses,
  codeTampon,
  estTampon,
  placesTampon,
  lireCode,
  typeEmplacement,
  emplacementValide,
  distance,
  emplacementsParProximite,
  emplacementsDuType,
  emplacementsHaut,
  emplacementsMixtes,
  accepteFamille,
  typeAttendu,
  capacite,
  peutPartager,
  comparerLots,
  lotFifo,
  ordreFifo,
  deplier,
  etatMagasin,
  proposerPlan,
  verifierPlan,
  ordreSortie,
  planSortie,
};
