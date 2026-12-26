// Import du stock depuis le fichier Excel du magasin (feuille « GEST » : ID, Codice, Punto presa, lotto, qta,
// stdpack, data). Décision du 2026-12-14 : l'administrateur importe le fichier dans « Gestion de stock » ;
// toutes les lignes douteuses sont corrigées à la main dans l'aperçu (comme le packing list) avant que le
// stock de l'application soit remplacé.
//
// Règles :
//   - 5 familles sont importées : bobines (niveau 0 des blocs A à D et H), bobines WIP (niveau 0 des blocs E à G,
//     « 02_WIP_P1_0600 » = 0600), cosses, cartons de cosses et connecteurs (ajoutés le 2026-12-15, même contrôle).
//     Le reste (places mixtes des blocs G et H, places bloquées, MAG EXPORT…) est ignoré et listé ;
//   - nombre de produits = qta ÷ stdpack (10000 ÷ 5000 = 2 cosses). Un reste : à corriger. qta 0 ou vide : ignorée ;
//   - le lot douteux (date, heure, QR collé, référence, trop court) : à corriger à la main ;
//   - date de réception = colonne « data » ; vide, année seule ou dans le futur : à corriger ;
//   - la référence doit être dans le catalogue Articles, de la bonne famille pour l'emplacement.
//   - Connecteurs (décision du 2026-12-26) : le lot doit être celui du ticket, sinon le ticket ne passe pas à la sortie
//     (« Garder » impossible : le lot faux se corrige à la main). Un carton déjà entamé dans l'ancienne application
//     (moins de pièces que le carton habituel de la référence, ou le reste de qta ÷ stdpack : 3450 ÷ 500 = 6 cartons
//     de 500 + 1 carton entamé de 450) devient un carton entamé de l'application avec un nouveau ticket à imprimer.
const { codeDuNumero, typeEmplacement, nomEmplacement } = require('./plan');
const { normaliserReference, typesDuCatalogue } = require('./articles');
const { lireXls } = require('./lire-excel');
const ExcelJS = require('exceljs');
const { ticketPossible, lotDuTicket } = require('./cartons-entames');

const MAX_LIGNES = 20000;
const MAX_NOMBRE = 1000000;

// Familles importées, par type d'emplacement
const FAMILLE_DU_TYPE = { bobine: 'bobine', bobine_wip: 'bobine_wip', cosse: 'cosse', carton_cosse: 'carton_cosse', connecteur: 'connecteur' };
// Famille du catalogue Articles attendue pour chaque famille d'emplacement
const ARTICLE_ATTENDU = { bobine: 'bobine', bobine_wip: 'bobine', cosse: 'cosse', carton_cosse: 'cosse', connecteur: 'connecteur' };
const LIBELLE_FAMILLE = { bobine: 'bobines', bobine_wip: 'bobines WIP', cosse: 'cosses', carton_cosse: 'cartons de cosses', connecteur: 'connecteurs' };
const LIBELLE_TYPE = { bloque: 'emplacement bloqué (place interdite)', mixte: 'place mixte (blocs G et H) : rangez ces produits avec le mobile' };

// Colonnes de la feuille, trouvées par leur en-tête
const COLONNES = {
  id: /^id$/i,
  reference: /^(codice|code|r[ée]f[ée]rence|articolo|article)$/i,
  punto: /^punto\s*pres[as]a?$|^emplacement$/i,
  lot: /^(lotto|lot)$/i,
  qta: /^(qta|qt[ée]|quantit[àaé]e?)$/i,
  stdpack: /^std\s*pack$/i,
  data: /^(data|date)$/i,
};
const OBLIGATOIRES = ['reference', 'punto', 'qta', 'stdpack'];

const deuxChiffres = (n) => String(n).padStart(2, '0');

// Date Excel (objet Date de ExcelJS, en UTC) → « JJ/MM/AAAA hh:mm:ss » (ou « JJ/MM/AAAA » à minuit)
function texteDate(d) {
  const jour = `${deuxChiffres(d.getUTCDate())}/${deuxChiffres(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  const h = d.getUTCHours() + d.getUTCMinutes() + d.getUTCSeconds();
  return h ? `${jour} ${deuxChiffres(d.getUTCHours())}:${deuxChiffres(d.getUTCMinutes())}:${deuxChiffres(d.getUTCSeconds())}` : jour;
}

// Valeur d'une cellule en texte
function texteCellule(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return texteDate(v);
  if (typeof v === 'object') {
    if (v.result !== undefined) return texteCellule(v.result);
    if (v.text !== undefined) return String(v.text).trim();
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('').trim();
    return '';
  }
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  return String(v).trim();
}

// ---------- Classeur LibreOffice .ods : content.xml du zip ----------
const ENTITES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decoder = (t) => t.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return ENTITES[e] ?? m;
});
const attribut = (attrs, nom) => new RegExp(`${nom}="([^"]*)"`).exec(attrs)?.[1] ?? null;

// Texte d'une cellule : paragraphes <text:p>, <text:s/> = espaces
function texteOds(contenu) {
  if (!contenu) return '';
  const paragraphes = [...contenu.matchAll(/<text:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/text:p>)/g)].map((m) => m[1] ?? '');
  return paragraphes.map((p) => decoder(p
    .replace(/<text:s\b[^>]*?text:c="(\d+)"[^>]*\/>/g, (x, n) => ' '.repeat(Number(n)))
    .replace(/<text:s\b[^>]*\/>/g, ' ')
    .replace(/<text:tab\b[^>]*\/>/g, '\t')
    .replace(/<[^>]+>/g, ''))).join('\n').trim();
}

function valeurOds(attrs, contenu) {
  const type = attribut(attrs, 'office:value-type');
  if (type === 'float' || type === 'percentage' || type === 'currency') return attribut(attrs, 'office:value') ?? texteOds(contenu);
  if (type === 'date') {
    const d = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2}))?/.exec(attribut(attrs, 'office:date-value') ?? '');
    if (d) return texteDate(new Date(Date.UTC(+d[1], +d[2] - 1, +d[3], +(d[4] ?? 0), +(d[5] ?? 0), +(d[6] ?? 0))));
  }
  return texteOds(contenu);
}

async function lireOds(buf) {
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(buf);
  const fichier = zip.file('content.xml');
  if (!fichier) throw new Error('content.xml absent');
  const xml = await fichier.async('string');
  const feuilles = [];
  for (const t of xml.matchAll(/<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/g)) {
    const lignes = [];
    for (const r of t[2].matchAll(/<table:table-row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:table-row>)/g)) {
      const cellules = [];
      let vides = 0; // cellules vides en attente (posées seulement si une cellule pleine suit)
      for (const c of (r[2] ?? '').matchAll(/<table:(?:covered-)?table-cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:(?:covered-)?table-cell>)/g)) {
        const repetition = Math.min(Number(attribut(c[1], 'table:number-columns-repeated') ?? 1), 1000);
        const v = valeurOds(c[1], c[2]);
        if (v === '') { vides += repetition; continue; }
        for (; vides > 0; vides--) cellules.push('');
        for (let k = 0; k < repetition; k++) cellules.push(v);
      }
      if (!cellules.length) continue; // ligne vide (souvent répétée des milliers de fois)
      const repetition = Math.min(Number(attribut(r[1], 'table:number-rows-repeated') ?? 1), MAX_LIGNES);
      for (let k = 0; k < repetition; k++) lignes.push(cellules);
    }
    feuilles.push({ nom: decoder(attribut(t[1], 'table:name') ?? ''), lignes });
  }
  return feuilles;
}

// Feuilles du classeur : [{ nom, lignes: [[cellules]] }]
async function lireFeuilles(buf, nom = '') {
  const ext = String(nom).toLowerCase().split('.').pop();
  if (buf.subarray(0, 4).toString('hex') === 'd0cf11e0' || ext === 'xls') {
    return [{ nom: '1re feuille', lignes: lireXls(buf).map((l) => l.map(texteCellule)) }];
  }
  if (buf.subarray(0, 2).toString() !== 'PK') {
    throw Object.assign(new Error('Format non lu : choisissez le fichier Excel (.xlsx, .xls) ou LibreOffice (.ods).'), { status: 400 });
  }
  if (ext === 'ods' || buf.includes('application/vnd.oasis.opendocument.spreadsheet')) return lireOds(buf);
  const classeur = new ExcelJS.Workbook();
  await classeur.xlsx.load(buf);
  return classeur.worksheets.map((f) => {
    const lignes = [];
    f.eachRow({ includeEmpty: false }, (ligne) => {
      const cellules = [];
      ligne.eachCell({ includeEmpty: true }, (c, col) => { cellules[col - 1] = texteCellule(c.value); });
      lignes.push(Array.from(cellules, (v) => v ?? ''));
    });
    return { nom: f.name, lignes };
  });
}

// En-tête d'une feuille : { index des colonnes, ligne de l'en-tête } ou null
function trouverEnTete(lignes) {
  for (let i = 0; i < Math.min(lignes.length, 30); i++) {
    const cellules = lignes[i].map((c) => String(c ?? '').trim());
    const cols = {};
    for (const [cle, motif] of Object.entries(COLONNES)) cols[cle] = cellules.findIndex((c) => motif.test(c));
    if (OBLIGATOIRES.every((k) => cols[k] >= 0)) return { cols, debut: i + 1 };
  }
  return null;
}

// Fichier → { feuille, lignes: [{ n, id, reference, punto, lot, qta, stdpack, data }] } (valeurs brutes, en texte)
async function lireFichierStock(buf, nom) {
  const feuilles = await lireFeuilles(buf, nom);
  for (const f of feuilles) {
    const entete = trouverEnTete(f.lignes);
    if (!entete) continue;
    const { cols, debut } = entete;
    const val = (l, k) => (cols[k] >= 0 ? String(l[cols[k]] ?? '').trim() : '');
    const lignes = [];
    f.lignes.slice(debut).forEach((l, k) => {
      const ligne = { n: debut + k + 1 };
      for (const cle of Object.keys(COLONNES)) ligne[cle] = val(l, cle);
      if (!ligne.reference && !ligne.punto && !ligne.qta) return; // ligne vide
      lignes.push(ligne);
    });
    if (lignes.length > MAX_LIGNES) throw Object.assign(new Error(`${MAX_LIGNES} lignes au maximum`), { status: 400 });
    return { feuille: f.nom, lignes };
  }
  throw Object.assign(new Error('Aucune feuille avec les colonnes « Codice », « Punto presa », « qta » et « stdpack » dans ce fichier.'), { status: 400 });
}

// « 02_WIP_P1_0600 » → 0600 ; « 12 » → 0012 ; « AC » → E313. Code de l'emplacement ou null.
function lireEmplacementGest(brut) {
  const t = String(brut ?? '').trim().toUpperCase().replace(/^\d+_WIP_P\d+_/, '');
  return codeDuNumero(t);
}

// « 45 000 », « 45000 », « 45000,5 » → nombre ; null si illisible ou vide
function lireNombre(brut) {
  const t = String(brut ?? '').replace(/[\s  ]/g, '').replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

// Date de réception (colonne « data ») → { date: 'AAAA-MM-JJ hh:mm:ss' } ou { erreur }
function lireDate(brut, maintenant = new Date()) {
  const t = String(brut ?? '').trim();
  if (!t) return { erreur: 'date de réception manquante' };
  if (/^\d{4}$/.test(t)) return { erreur: `date incomplète « ${t} » (année seule)` };
  let j;
  let m;
  let a;
  let h = 0;
  let mi = 0;
  let s = 0;
  let r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?$/.exec(t);
  if (r) [, j, m, a, h = 0, mi = 0, s = 0] = r;
  else if ((r = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]+(\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(t))) [, a, m, j, h = 0, mi = 0, s = 0] = r;
  else if (/^\d{5}(\.\d+)?$/.test(t)) {
    // numéro de date d'Excel (ancien .xls) : jours depuis le 30/12/1899
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(Number(t) * 86400000));
    [j, m, a, h, mi, s] = [d.getUTCDate(), d.getUTCMonth() + 1, d.getUTCFullYear(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()];
  } else return { erreur: `date illisible « ${t} »` };
  [j, m, a, h, mi, s] = [j, m, a, h, mi, s].map(Number);
  const d = new Date(a, m - 1, j, h, mi, s);
  if (d.getFullYear() !== a || d.getMonth() !== m - 1 || d.getDate() !== j || h > 23 || mi > 59 || s > 59) return { erreur: `date impossible « ${t} »` };
  if (a < 2000) return { erreur: `date trop ancienne « ${t} »` };
  const finDuJour = new Date(maintenant.getFullYear(), maintenant.getMonth(), maintenant.getDate(), 23, 59, 59);
  if (d > finDuJour) return { erreur: `date dans le futur « ${t} »` };
  return { date: `${a}-${deuxChiffres(m)}-${deuxChiffres(j)} ${deuxChiffres(h)}:${deuxChiffres(mi)}:${deuxChiffres(s)}` };
}

// Date du jour au format du fichier : « 15/12/2026 »
const formatJour = (d) => `${deuxChiffres(d.getDate())}/${deuxChiffres(d.getMonth() + 1)}/${d.getFullYear()}`;

// Lot écrit comme sur les tickets : « 202514534 », « 202514534-1 », lot double « 202616162-3/202616333-3 »
const lotDeTickets = (lot) => String(lot ?? '').split('/').every((x) => /^\d{4,12}(-\d{1,4})?$/.test(x.trim()));

// Lot douteux : { sorte, message } ou null si le lot paraît juste
function lotDouteux(lot, reference) {
  const t = String(lot ?? '').trim();
  if (!t) return { sorte: 'vide', message: 'lot manquant' };
  if (t.includes(';')) return { sorte: 'qr', message: 'le lot contient un QR complet collé' };
  if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}/.test(t) || /\d{1,2}:\d{2}/.test(t)) return { sorte: 'date', message: 'le lot est une date ou une heure' };
  if (reference && normaliserReference(t) === normaliserReference(reference)) return { sorte: 'reference', message: 'le lot est la référence' };
  if (/^\d{1,5}$/.test(t)) return { sorte: 'court', message: `lot trop court « ${t} » (année seule ou nombre)` };
  return null;
}

// Analyse d'une ligne (sans le catalogue) : { ...ligne, code, numero, famille, nombre, date, etat, problemes, motif }
// Corrections possibles de l'aperçu : reference, punto, lot, data, nombre (nombre de produits tapé),
// lot_accepte (garder le lot tel quel), retiree (ligne retirée à la main).
function analyserLigne(brute, maintenant) {
  const l = {
    n: Number(brute?.n) || null,
    id: String(brute?.id ?? '').trim().slice(0, 30),
    reference: normaliserReference(String(brute?.reference ?? '')).slice(0, 50),
    punto: String(brute?.punto ?? '').trim().slice(0, 40),
    lot: String(brute?.lot ?? '').trim().slice(0, 100),
    qta: String(brute?.qta ?? '').trim().slice(0, 20),
    stdpack: String(brute?.stdpack ?? '').trim().slice(0, 20),
    data: String(brute?.data ?? '').trim().slice(0, 40),
    nombre_saisi: brute?.nombre_saisi === undefined || brute?.nombre_saisi === null || brute?.nombre_saisi === '' ? null : Number(brute.nombre_saisi),
    niveau_saisi: [1, 2, 3].includes(Number(brute?.niveau_saisi)) ? Number(brute.niveau_saisi) : null,
    lot_accepte: !!brute?.lot_accepte,
    nombre_verifie: !!brute?.nombre_verifie, // carton de cosses à 1 produit : vérifié, gardé
    retiree: !!brute?.retiree,
    // connecteur : carton entamé coché (true) ou décoché (false) à la main ; null : proposé par l'analyse
    entame_saisi: brute?.entame_saisi === true ? true : brute?.entame_saisi === false ? false : null,
  };
  const sortie = {
    ...l, code: null, numero: null, famille: null, nombre: null, pieces: null, niveau: null, date: null, etat: 'ok', problemes: [], motif: null,
    // connecteurs entamés : entames cartons de la ligne ont pieces_entame pièces (carton plein : pieces_normales)
    entame_possible: false, entame_suggere: false, entame: false, entame_reste: false, entames: 0, pieces_entame: null, pieces_normales: null,
  };
  const ignorer = (motif) => ({ ...sortie, etat: 'ignoree', motif });
  if (l.retiree) return ignorer('retirée à la main');

  const code = lireEmplacementGest(l.punto);
  if (!l.punto) return ignorer('sans emplacement');
  if (!code) return ignorer(`« ${l.punto} » n'est pas un emplacement du magasin`);
  const type = typeEmplacement(code);
  sortie.code = code;
  sortie.numero = nomEmplacement(code);
  const famille = FAMILLE_DU_TYPE[type];
  if (!famille) return ignorer(`${sortie.numero} : ${LIBELLE_TYPE[type] ?? type}`);
  sortie.famille = famille;

  const qta = lireNombre(l.qta);
  const probleme = (champ, message, sorte = null) => sortie.problemes.push({ champ, message, sorte });

  if (famille === 'bobine_wip') {
    // bobine WIP P1 : une bobine par ligne ; qta = son niveau (1, 2 ou 3), pièces inconnues (comme au retour WIP)
    if (l.niveau_saisi === null && (qta === null || qta === 0)) return ignorer(l.qta ? 'quantité 0' : 'quantité vide');
    if (!l.reference) probleme('reference', 'référence manquante');
    sortie.nombre = 1;
    if (l.niveau_saisi !== null) sortie.niveau = l.niveau_saisi;
    else if ([1, 2, 3].includes(qta)) sortie.niveau = qta;
    else probleme('niveau', `niveau « ${l.qta} » : choisissez le niveau 1, 2 ou 3`);
  } else {
    if (l.nombre_saisi === null && (qta === null || qta === 0)) return ignorer(l.qta ? 'quantité 0' : 'quantité vide');
    if (!l.reference) probleme('reference', 'référence manquante');
    analyserNombre(l, qta, sortie, probleme, famille);
    // un carton ne contient presque jamais une seule cosse : à vérifier (qta et stdpack se corrigent, ou « Garder 1 »)
    if (famille === 'carton_cosse' && sortie.nombre === 1 && l.nombre_saisi === null && !l.nombre_verifie) {
      probleme('nombre', `un seul produit dans ce carton (${l.qta} ÷ ${l.stdpack}) : vérifiez qta et stdpack, ou gardez 1`, 'carton_1');
    }
  }

  if (famille === 'bobine_wip') {
    // Bobines WIP P1 (décision du 2026-12-15) : seule la référence compte (règle « WIP : référence seulement ») ;
    // le lot est gardé tel quel (« WIP » s'il est vide) et une date illisible est remplacée par celle de l'import
    if (!l.lot) sortie.lot_wip = 'WIP';
    const d = lireDate(l.data, maintenant);
    sortie.date = d.date ?? lireDate(formatJour(maintenant), maintenant).date;
  } else {
    const douteux = lotDouteux(l.lot, l.reference);
    // connecteur : le lot doit être celui du ticket (scanné à la sortie) ; « Garder » est impossible
    if (douteux && famille === 'connecteur') probleme('lot', `${douteux.message} : tapez le lot du ticket (connecteur : son ticket ne passerait pas à la sortie)`, 'lot_connecteur');
    else if (famille === 'connecteur' && !lotDeTickets(l.lot)) probleme('lot', `lot « ${l.lot} » : tapez le lot du ticket, en chiffres (ex. 202514534 ; connecteur : son ticket ne passerait pas à la sortie)`, 'lot_connecteur');
    else if (douteux && (douteux.sorte === 'vide' || !l.lot_accepte)) probleme('lot', douteux.message, douteux.sorte);

    const d = lireDate(l.data, maintenant);
    if (d.erreur) probleme('data', d.erreur);
    else sortie.date = d.date;
  }

  if (sortie.problemes.length) sortie.etat = 'corriger';
  return sortie;
}

// Nombre de produits = qta ÷ stdpack ; pièces de chaque produit = stdpack (comme la quantité du ticket vert).
// Si le nombre est tapé à la main et que qta ne fait pas nombre × stdpack, les pièces restent inconnues.
// Connecteur : le reste de qta ÷ stdpack est un carton entamé (sauf si « entamé » est décoché).
function analyserNombre(l, qta, sortie, probleme, famille = null) {
  const std = lireNombre(l.stdpack);
  const stdValide = Number.isInteger(std) && std >= 1 && std <= 10000000;
  if (l.nombre_saisi !== null) {
    if (Number.isInteger(l.nombre_saisi) && l.nombre_saisi >= 1 && l.nombre_saisi <= MAX_NOMBRE) sortie.nombre = l.nombre_saisi;
    else probleme('nombre', 'nombre invalide (nombre entier de produits, 1 au moins)');
  } else {
    if (qta < 0) probleme('nombre', `quantité négative (${l.qta})`);
    else if (!std || std <= 0) probleme('nombre', 'stdpack manquant : tapez le nombre de produits');
    else if (!Number.isInteger(qta / std) && famille === 'connecteur' && stdValide && Number.isInteger(qta) && Math.floor(qta / std) < MAX_NOMBRE) {
      sortie.entame_possible = true;
      if (l.entame_saisi !== false) {
        const pleins = Math.floor(qta / std);
        Object.assign(sortie, { nombre: pleins + 1, pieces: std, entame: true, entame_reste: true, entames: 1, pieces_entame: qta - pleins * std, pieces_normales: std });
        return;
      }
      probleme('nombre', `${l.qta} ÷ ${l.stdpack} = ${(qta / std).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} : cochez « entamé » (le reste est un carton entamé) ou tapez le nombre de produits`);
    } else if (!Number.isInteger(qta / std)) probleme('nombre', `${l.qta} ÷ ${l.stdpack} = ${(qta / std).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} : tapez le nombre de produits`);
    else if (qta / std > MAX_NOMBRE) probleme('nombre', 'nombre trop grand');
    else sortie.nombre = qta / std;
  }
  if (sortie.nombre !== null && stdValide && qta === sortie.nombre * std) sortie.pieces = std;
}

// Analyse de toutes les lignes, avec le catalogue Articles : { lignes, resume }
async function analyserLignes(connexion, brutes, maintenant = new Date()) {
  if (!Array.isArray(brutes) || !brutes.length) throw Object.assign(new Error('Aucune ligne à importer'), { status: 400 });
  if (brutes.length > MAX_LIGNES) throw Object.assign(new Error(`${MAX_LIGNES} lignes au maximum`), { status: 400 });
  const lignes = brutes.map((b) => analyserLigne(b, maintenant));
  const catalogue = await typesDuCatalogue(connexion, lignes.filter((l) => l.etat !== 'ignoree' && l.reference).map((l) => l.reference));
  for (const l of lignes) {
    if (l.etat === 'ignoree' || !l.reference) continue;
    const article = catalogue.get(l.reference);
    const attendu = ARTICLE_ATTENDU[l.famille];
    if (!article) {
      l.problemes.unshift({ champ: 'reference', message: `${l.reference} n'est pas dans le catalogue Articles : ajoutez-la dans Articles, ou corrigez la référence`, sorte: null });
    } else if (article.type !== attendu) {
      l.problemes.unshift({ champ: 'reference', message: `${l.reference} est un article « ${article.type} », mais ${l.numero} est un emplacement de ${LIBELLE_FAMILLE[l.famille]}`, sorte: null });
    } else {
      l.taille_bobine = article.taille_bobine;
      l.type_cosse = article.type_cosse;
    }
    l.etat = l.problemes.length ? 'corriger' : 'ok';
  }
  analyserEntames(lignes);
  const ok = lignes.filter((l) => l.etat === 'ok');
  const parFamille = {};
  for (const f of Object.keys(LIBELLE_FAMILLE)) {
    const liste = ok.filter((l) => l.famille === f);
    parFamille[f] = { lignes: liste.length, produits: liste.reduce((s, l) => s + l.nombre, 0), emplacements: new Set(liste.map((l) => l.code)).size };
  }
  return {
    lignes,
    resume: {
      total: lignes.length,
      ok: ok.length,
      corriger: lignes.filter((l) => l.etat === 'corriger').length,
      ignorees: lignes.filter((l) => l.etat === 'ignoree').length,
      produits: ok.reduce((s, l) => s + l.nombre, 0),
      entames: ok.reduce((s, l) => s + (l.entame ? l.entames : 0), 0), // cartons de connecteurs entamés (nouveau ticket)
      familles: parFamille,
    },
  };
}

// Pièces du carton habituel de chaque référence de connecteur : le stdpack le plus fréquent de ses lignes (une ligne de
// l'ancienne application = un carton) ; à égalité, le plus grand.
function piecesHabituelles(lignes) {
  const parRef = new Map();
  for (const l of lignes) {
    if (l.famille !== 'connecteur' || l.etat === 'ignoree' || !l.pieces || !l.reference) continue;
    const m = parRef.get(l.reference) ?? new Map();
    m.set(l.pieces, (m.get(l.pieces) ?? 0) + 1);
    parRef.set(l.reference, m);
  }
  const habituel = new Map();
  for (const [ref, m] of parRef) habituel.set(ref, [...m].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0]);
  return habituel;
}

// Connecteurs déjà entamés dans l'ancienne application (décision du 2026-12-26). Proposé : un seul carton sur la ligne,
// avec moins de pièces que le carton habituel de la référence (2425 au lieu de 3600) ; l'administrateur coche ou décoche.
// Chaque carton entamé aura un nouveau ticket : son lot doit pouvoir s'écrire sur un ticket.
function analyserEntames(lignes) {
  const habituel = piecesHabituelles(lignes);
  for (const l of lignes) {
    if (l.famille !== 'connecteur' || l.etat === 'ignoree') continue;
    if (!l.entame_reste && l.pieces && l.nombre) {
      const h = habituel.get(l.reference) ?? l.pieces;
      l.entame_possible = true;
      l.entame_suggere = l.nombre === 1 && h > l.pieces;
      l.entame = l.entame_saisi ?? l.entame_suggere;
      if (l.entame) Object.assign(l, { entames: l.nombre, pieces_entame: l.pieces, pieces_normales: Math.max(h, l.pieces) });
    }
    if (!l.entame || !l.reference) continue;
    if (!l.problemes.some((p) => p.champ === 'lot') && !lotDuTicket(l.lot)) {
      l.problemes.push({ champ: 'lot', message: `carton entamé : son nouveau ticket demande le lot du ticket (4 à 12 chiffres, ex. 202514534), pas « ${l.lot} »`, sorte: 'lot_entame' });
    } else if (lotDuTicket(l.lot) && !ticketPossible(l.reference, l.lot)) {
      l.problemes.push({ champ: 'reference', message: `carton entamé : la référence « ${l.reference} » ne peut pas aller sur un ticket (« ; » ou « | »)`, sorte: null });
    }
    l.etat = l.problemes.length ? 'corriger' : 'ok';
  }
}

module.exports = {
  lireFichierStock, analyserLignes, analyserLigne, lireEmplacementGest, lireDate, lotDouteux, lireNombre, LIBELLE_FAMILLE,
};
