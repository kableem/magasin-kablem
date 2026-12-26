// Plan du magasin (le même que la page Emplacements du web, frontend/src/app/pages/emplacements/plan-magasin.ts).
//
// Blocs A à H, niveaux 0 (sol) à 4 (haut). A et H : une seule façade, contre un mur ; les autres : deux façades.
// La porte de sortie vers la production est dans le mur du fond, dans l'allée entre D et E.
// Code de l'application = lettre du bloc + niveau + numéro sur 2 chiffres (ex. A110, E127).
// Par niveau d'une façade : 11 emplacements (14 pour E, 17 pour F et G, 23 pour H) ; façade 1 = 00 → n-1, façade 2 = n → 2n-1.
// Niveau 0 = bobines ; niveaux 1-2 = cosses (et le niveau 3 du bloc E) ; les autres niveaux = connecteurs.
//
// Numéros du magasin : ceux imprimés sur les étiquettes du rayonnage (0012, 0614, A … N, AB, AC, Z … O).
// Ils ne concernent que les places des cosses ; le QR d'une étiquette contient exactement ce texte.

const BLOCS = {
  // bloc A : pas de niveau 2 (étiquettes 0023 à 0033 retirées le 2026-12-09) : rack à 4 niveaux (0, 1, 3, 4)
  A: { nbFacades: 1, emplacements: 11, niveauxCosses: [1, 2], niveauxAbsents: [2] },
  // bloc B : pas de niveau 2 non plus (0078 à 0088 et 0133 à 0143 retirées le 2026-12-09) : 4 niveaux
  B: { nbFacades: 2, emplacements: 11, niveauxCosses: [1, 2], niveauxAbsents: [2] },
  // bloc C : pas de niveau 2 (0188 à 0198 et 0243 à 0253 retirées le 2026-12-24) : 4 niveaux
  C: { nbFacades: 2, emplacements: 11, niveauxCosses: [1, 2], niveauxAbsents: [2] },
  // bloc D (2026-12-24) : façade A (près de la porte) à 6 niveaux : 0 bobines, 1 et 2 cosses séparées, 3 = rangée de
  // cosses séparées A9 → A1, 4 et 5 = connecteurs (0366-0374, 0377-0385) ; façade B : 5 niveaux (3 et 4 = connecteurs)
  D: { nbFacades: 2, emplacements: 11, niveauxCosses: [1, 2, 3], nbNiveaux: 6, niveauxCossesFacade2: [1, 2] },
  E: { nbFacades: 2, emplacements: 14, niveauxCosses: [1, 2, 3], nbNiveaux: 6 }, // un niveau de plus : 4 et 5 = connecteurs
  // bloc F : pas de niveau 2 non plus (0774 à 0790 et 0859 à 0875 retirées le 2026-12-09) : 4 niveaux
  F: { nbFacades: 2, emplacements: 17, niveauxCosses: [1, 2], niveauxAbsents: [2] },
  // bloc G : 17 places par façade, comme F (2026-12-09) ; pas de niveau 3 (rack retiré le 2026-12-24)
  G: { nbFacades: 2, emplacements: 17, niveauxCosses: [1, 2], niveauxAbsents: [3] },
  // bloc H : 23 places (étiquettes 1080 à 1102 au niveau 0, 2026-12-12) ; pas de niveau 3 (1149 à 1171 retirées le 2026-12-23)
  H: { nbFacades: 1, emplacements: 23, niveauxCosses: [1, 2], niveauxAbsents: [3] },
};
const NIVEAUX = [0, 1, 2, 3, 4];
// Niveaux d'un bloc : 0 à 4, ou 0 à 5 pour le bloc E (un niveau de plus) ; sans le niveau 2 pour le bloc A.
// Calculés une seule fois (le plan ne change pas pendant que le serveur tourne) : lireCode les lit des milliers de fois.
const NIVEAUX_DU_BLOC = new Map(Object.entries(BLOCS).map(([bloc, b]) => [
  bloc, Array.from({ length: b.nbNiveaux ?? NIVEAUX.length }, (_, n) => n).filter((n) => !(b.niveauxAbsents ?? []).includes(n)),
]));
const niveauxDe = (bloc) => [...NIVEAUX_DU_BLOC.get(bloc)];

// Allée d'accès : 0 = allée de la porte (D façade 1 et E façade 2), puis en s'éloignant
const ALLEE = {
  D1: 0, D2: 1, C1: 1, C2: 2, B1: 2, B2: 3, A1: 3,
  E2: 0, E1: 1, F2: 1, F1: 2, G2: 2, G1: 3, H1: 3,
};

const codeEmplacement = (bloc, niveau, numero) => `${bloc}${niveau}${String(numero).padStart(2, '0')}`;

// Décompose un code (ex. E127) ; null si l'emplacement n'existe pas
function lireCode(code) {
  const m = /^([A-H])([0-5])(\d{2})$/.exec(code || '');
  if (!m) return null;
  const bloc = m[1];
  const niveau = Number(m[2]);
  if (!NIVEAUX_DU_BLOC.get(bloc).includes(niveau)) return null; // niveau 5 : bloc E seulement ; pas de niveau 2 dans le bloc A
  const numero = Number(m[3]);
  const { nbFacades, emplacements: n } = BLOCS[bloc];
  if (numero > nbFacades * n - 1) return null;
  const facade = numero < n ? 1 : 2;
  // Position dans le rayonnage : 0 = contre le mur du fond … n - 1 = bout ouvert
  const position = facade === 2 ? 2 * n - 1 - numero : bloc === 'D' ? numero : n - 1 - numero;
  return { code, bloc, niveau, numero, facade, position, allee: ALLEE[`${bloc}${facade}`] };
}

// Niveau 0 (bobines) : les blocs A à D et H reçoivent les bobines des imports (02_MP). Le niveau 0 des blocs E, F et G
// = bobines WIP P1 (retours entamés de la production) : elles sortent toujours en premier (export, demandes de la production).
// Bloc H (utilisé depuis le 2026-12-23) : niveau 0 = bobines ; niveaux 1, 2 et 4 = places « mixtes » : cosses séparées,
// palettes de cartons de cosses ou connecteurs (une palette par place, comme ailleurs), rangement automatique en dernier.
const BLOCS_BOBINES = ['A', 'B', 'C', 'D', 'H'];
const BLOCS_WIP = ['E', 'F', 'G'];
// blocs G et H (2026-12-24) : niveau 0 = bobines (WIP P1 pour G, 02_MP pour H) ; les autres niveaux = places mixtes
const BLOCS_MIXTES = ['G', 'H'];
const FAMILLES_MIXTES = ['cosse', 'carton_cosse', 'connecteur'];
// Cosses (2026-12-24) : les cosses séparées seulement dans les blocs D et E, près de la porte (niveaux 1 et 2, et 3 du
// bloc E) ; les niveaux de cosses des autres blocs (1 de A, B, C et F) = palettes de cartons de cosses
const BLOCS_CARTONS_COSSES = ['A', 'B', 'C', 'F'];
// Emplacements où l'on ne pose rien (code → raison)
const EMPLACEMENTS_BLOQUES = new Map([
  ['D000', 'près du bureau : obstacle, on ne peut pas y poser de bobine'],
  // bloc D, près du bureau (2 premières places, façade A) : pas de place en haut ; la rangée de cosses A9 → A1 (niveau 3)
  // commence aussi à la 3e place (2026-12-24)
  ...['D300', 'D301'].map((c) => [c, 'près du bureau : la rangée de cosses A9 à A1 commence plus loin']),
  ...['D400', 'D401', 'D500', 'D501'].map((c) => [c, 'près du bureau : pas de place pour les connecteurs']),
  // bloc D façade B : 5 niveaux seulement (pas de niveau 5, la rangée A9 → A1 n'existe que sur la façade A)
  ...Array.from({ length: 11 }, (_, i) => `D5${11 + i}`).map((c) => [c, 'pas d\'emplacement : la façade B du bloc D a 5 niveaux']),
]);

// Type de produit rangé à cet emplacement : bobine, cosse (cosses séparées) ou connecteur ; 'bobine_wip' (bobines WIP P1,
// niveau 0 des blocs E à G) ; 'carton_cosse' (palettes de cartons de cosses : niveau 1 des blocs A, B, C et F) ;
// 'mixte' (niveaux 1, 2 et 4 des blocs G et H : cosses, cartons de cosses ou connecteurs) ; 'bloque' (on n'y pose rien) ; null : code inconnu
// Le type de chaque emplacement est calculé une fois pour tout le plan (moteur de rangement : des milliers d'appels).
let typesDuPlan = null; // code → type
function typeEmplacement(code) {
  typesDuPlan ??= new Map(TOUS.map((c) => [c, typeCalcule(c)]));
  return typesDuPlan.get(code) ?? null; // code inconnu : null
}
function typeCalcule(code) {
  const e = lireCode(code);
  if (!e) return null;
  if (EMPLACEMENTS_BLOQUES.has(code)) return 'bloque';
  if (e.niveau === 0) return BLOCS_BOBINES.includes(e.bloc) ? 'bobine' : 'bobine_wip';
  if (BLOCS_MIXTES.includes(e.bloc)) return 'mixte';
  // niveaux de cosses de la façade (bloc D : la façade B n'a pas la rangée A9 → A1)
  const cosses = (e.facade === 2 && BLOCS[e.bloc].niveauxCossesFacade2) || BLOCS[e.bloc].niveauxCosses;
  if (BLOCS_CARTONS_COSSES.includes(e.bloc) && cosses.includes(e.niveau)) return 'carton_cosse';
  return cosses.includes(e.niveau) ? 'cosse' : 'connecteur';
}

// Tous les codes du magasin
const TOUS = Object.entries(BLOCS).flatMap(([bloc, { nbFacades, emplacements }]) =>
  niveauxDe(bloc).flatMap((niveau) => Array.from({ length: nbFacades * emplacements }, (_, n) => codeEmplacement(bloc, niveau, n)))
);
// L'emplacement reçoit-il cette famille (bobine, bobine_wip, cosse, carton_cosse, connecteur) ? Places mixtes des blocs G et H :
// cosses, cartons de cosses et connecteurs
function accepteFamille(code, famille) {
  const type = typeEmplacement(code);
  return type === famille || (type === 'mixte' && FAMILLES_MIXTES.includes(famille));
}
// Place de bobines WIP P1 (niveau 0 des blocs E à G)
const estPlaceWip = (code) => typeEmplacement(code) === 'bobine_wip';

// ---------- Numéros du magasin ----------

// 0614 → 0627, ou 0697 → 0684 (sens décroissant)
function suite(premier, dernier) {
  const pas = dernier >= premier ? 1 : -1;
  return Array.from({ length: Math.abs(dernier - premier) + 1 }, (_, i) => String(premier + i * pas).padStart(4, '0'));
}
// Numéros qui commencent à la place n° « debut » (les places d'avant n'ont pas d'étiquette)
function apres(debut, numeros) {
  const liste = [];
  numeros.forEach((n, i) => (liste[debut + i] = n));
  return liste;
}

// A → N, ou Z → O : lettres comme les colonnes d'Excel
const rangLettre = (l) => [...l].reduce((s, c) => s * 26 + c.charCodeAt(0) - 64, 0);
function nomLettre(n) {
  let s = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
function lettres(premiere, derniere) {
  const a = rangLettre(premiere);
  const b = rangLettre(derniere);
  const pas = b >= a ? 1 : -1;
  return Array.from({ length: Math.abs(b - a) + 1 }, (_, i) => nomLettre(a + i * pas));
}

// bloc-façade → niveau → numéros, du mur du fond (position 0) au bout ouvert
const NUMEROTATION = {
  'A-1': { 0: suite(1, 11), 1: suite(12, 22), 3: suite(34, 44), 4: suite(45, 55) }, // 0023 à 0033 : niveau 2 retiré
  'B-1': { 0: suite(111, 121), 1: suite(122, 132), 3: suite(144, 154), 4: suite(155, 165) }, // 0133 à 0143 : niveau 2 retiré
  'B-2': { 0: suite(56, 66), 1: suite(67, 77), 3: suite(89, 99), 4: suite(100, 110) }, // 0078 à 0088 : niveau 2 retiré
  'C-1': { 0: suite(221, 231), 1: suite(232, 242), 3: suite(254, 264), 4: suite(265, 275) }, // 0243 à 0253 : niveau 2 retiré
  'C-2': { 0: suite(166, 176), 1: suite(177, 187), 3: suite(199, 209), 4: suite(210, 220) }, // 0188 à 0198 : niveau 2 retiré
  // niveaux 3 et 4 : les 2 premières places (côté mur du fond, près du bureau) sont bloquées, sans étiquette
  'D-1': { 0: suite(331, 341), 1: suite(342, 352), 2: suite(353, 363), 3: apres(2, ['A9', 'A8', 'A7', 'A6', 'A5', 'A4', 'A3', 'A2', 'A1']), 4: apres(2, suite(366, 374)), 5: apres(2, suite(377, 385)) },
  'D-2': { 0: suite(276, 286), 1: suite(287, 297), 2: suite(298, 308), 3: suite(309, 319), 4: suite(320, 330) },
  'E-2': { 0: suite(600, 613), 1: suite(614, 627), 2: suite(628, 641), 3: lettres('A', 'N'), 4: suite(642, 655), 5: suite(656, 669) },
  // Niveau 3 de la façade B : AC, AB puis Z → O (il n'y a pas d'étiquette « AA »)
  'E-1': { 0: suite(683, 670), 1: suite(697, 684), 2: suite(711, 698), 3: ['AC', 'AB', ...lettres('Z', 'O')], 4: suite(725, 712), 5: suite(739, 726) },
  'F-2': { 0: suite(756, 740), 1: suite(773, 757), 3: suite(807, 791), 4: suite(824, 808) }, // 0790 à 0774 : niveau 2 retiré
  'F-1': { 0: suite(841, 825), 1: suite(858, 842), 3: suite(892, 876), 4: suite(909, 893) }, // 0875 à 0859 : niveau 2 retiré
  // bloc G : niveau 0 (bobines WIP P1) ; façade A 0910 → 0926, façade B 1011 → 0995 (le premier contre le mur du fond) ;
  // façade A (2026-12-24) : niveau 1 0927 → 0943, niveau 2 0944 → 0960, niveau 4 0978 → 0994 (pas de niveau 3 : 0961 → 0977)
  'G-2': { 0: suite(910, 926), 1: suite(927, 943), 2: suite(944, 960), 4: suite(978, 994) },
  'G-1': { 0: suite(1011, 995), 1: suite(1028, 1012), 2: suite(1045, 1029), 4: suite(1079, 1063) }, // façade B (2026-12-24) ; 1046 → 1062 : niveau 3 retiré
  // bloc H, du mur du fond au bout ouvert : niveau 0 1080 → 1102 (2026-12-12) ;
  // niveau 1 1103 → 1125, niveau 2 1126 → 1148, niveau 4 1172 → 1194 (2026-12-23 ; niveau 3 1149 → 1171 retiré)
  'H-1': { 0: suite(1080, 1102), 1: suite(1103, 1125), 2: suite(1126, 1148), 4: suite(1172, 1194) }, // 1149 à 1171 : niveau 3 retiré
};

// Code → numéro du magasin (ex. A110 → 0012), et l'inverse
const NUMERO_DU_CODE = new Map();
for (const code of TOUS) {
  const e = lireCode(code);
  const numero = NUMEROTATION[`${e.bloc}-${e.facade}`]?.[e.niveau]?.[e.position];
  if (numero) NUMERO_DU_CODE.set(code, numero);
}
const CODE_DU_NUMERO = new Map([...NUMERO_DU_CODE].map(([code, numero]) => [numero, code]));

// « 0012 » ou « 12 » → A110 ; « AC » → E313 ; null si ce n'est pas un numéro du magasin
function codeDuNumero(texte) {
  const t = String(texte ?? '').trim().toUpperCase();
  if (/^\d{1,4}$/.test(t)) return CODE_DU_NUMERO.get(t.padStart(4, '0')) ?? null;
  return CODE_DU_NUMERO.get(t) ?? null;
}

// Produits non conformes (migration 061) : 3 zones hors rayonnages, après les blocs. Un produit posé dans une zone reste
// dans la gestion de stock (son emplacement est le code de la zone) mais il est bloqué pour toutes les sorties.
const ZONES_NC = [
  { code: 'NC-CQ', nom: 'Attente contrôle MP', court: 'Contrôle MP' },
  { code: 'NC-ROUGE', nom: 'Zone rouge', court: 'Zone rouge' },
  { code: 'NC-EXPORT', nom: 'Magasin export', court: 'Magasin export' },
];
const NOM_ZONE_NC = new Map(ZONES_NC.map((z) => [z.code, z.nom]));
const estZoneNc = (code) => NOM_ZONE_NC.has(code);

// Nom d'un emplacement pour les messages : « 0012 (A110) », ou le code seul s'il n'a pas de numéro
function nomEmplacement(code) {
  const numero = NUMERO_DU_CODE.get(code) ?? NOM_ZONE_NC.get(code);
  return numero ?? code;
}

// Dans un message pour le téléphone, chaque code qui a une étiquette est remplacé par son numéro :
// « allez en E127 » → « allez en 0614 » (le magasinier lit le numéro sur l'étiquette ; le code reste interne)
const avecNumeros = (texte) => String(texte ?? '').replace(/\b[A-H][0-5]\d{2}\b/g, (c) => nomEmplacement(c));

module.exports = {
  BLOCS, NIVEAUX, niveauxDe, ALLEE, TOUS, codeEmplacement, lireCode, typeEmplacement, BLOCS_BOBINES, BLOCS_WIP, BLOCS_MIXTES, FAMILLES_MIXTES, BLOCS_CARTONS_COSSES, accepteFamille,
  EMPLACEMENTS_BLOQUES, estPlaceWip,
  NUMERO_DU_CODE, codeDuNumero, nomEmplacement, avecNumeros, ZONES_NC, estZoneNc,
};
