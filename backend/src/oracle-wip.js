// Situation Oracle du WIP P1 (décision du 2026-12-22) : le fichier Excel « 02 WIP P1 » est une extraction de l'ERP
// Oracle (table KABLEM_MSI_MSE_MMT_V : ITEM_NUMBER, SECONDARY_INVENTORY_NAME, TOTAL_TRANSACTION_QUANTITY), actualisée
// sur le réseau de l'entreprise. Il est posé sur le serveur ; l'application le relit dès qu'il change (date ou taille
// du fichier), sans redémarrer : remplacer le fichier suffit pour avoir les chiffres à jour.
//
// Emplacement du fichier : ORACLE_WIP_P1 dans backend/.env (chemin complet, ou relatif au dossier backend) ;
// vide = le fichier .xlsx le plus récent du dossier backend/oracle/ dont le nom contient « wip » et « p1 ».
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');

const DOSSIER = path.join(__dirname, '..', 'oracle');
const SOUS_INVENTAIRE = '02_WIP_P1';
const normaliser = (r) => String(r ?? '').trim().replace(/\s+/g, ' ').toUpperCase();

let cache = null; // { chemin, mtimeMs, size, lu_le, quantites: Map(référence → quantité), lignes, erreur }

function cheminFichier() {
  const env = String(process.env.ORACLE_WIP_P1 ?? '').trim();
  if (env) return path.isAbsolute(env) ? env : path.join(__dirname, '..', env);
  let fichiers;
  try {
    fichiers = fs.readdirSync(DOSSIER);
  } catch {
    return null;
  }
  const candidats = fichiers
    .filter((f) => /\.xlsx$/i.test(f) && !f.startsWith('~$') && /wip/i.test(f) && /p\s*1/i.test(f))
    .map((f) => ({ f: path.join(DOSSIER, f), t: fs.statSync(path.join(DOSSIER, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  return candidats[0]?.f ?? null;
}

// valeur d'une cellule : le résultat d'une formule, le texte d'un texte enrichi
function valeur(c) {
  const v = c?.value;
  if (v && typeof v === 'object') {
    if ('result' in v) return v.result;
    if (v.richText) return v.richText.map((t) => t.text).join('');
  }
  return v;
}

// Lit le fichier : la ligne d'en-tête (ITEM_NUMBER, TOTAL_TRANSACTION_QUANTITY, SECONDARY_INVENTORY_NAME facultatif)
// est cherchée dans les 10 premières lignes de chaque feuille ; seules les lignes du sous-inventaire 02_WIP_P1 comptent.
async function lireFichier(chemin) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(chemin);
  for (const ws of wb.worksheets) {
    for (let n = 1; n <= Math.min(10, ws.rowCount); n++) {
      const cols = {};
      ws.getRow(n).eachCell((c, col) => { cols[normaliser(valeur(c))] = col; });
      const cRef = cols.ITEM_NUMBER;
      const cQte = cols.TOTAL_TRANSACTION_QUANTITY;
      if (!cRef || !cQte) continue;
      const cLieu = cols.SECONDARY_INVENTORY_NAME;
      const quantites = new Map();
      let lignes = 0;
      for (let i = n + 1; i <= ws.rowCount; i++) {
        const row = ws.getRow(i);
        const ref = normaliser(valeur(row.getCell(cRef)));
        if (!ref) continue;
        if (cLieu && normaliser(valeur(row.getCell(cLieu))) !== SOUS_INVENTAIRE) continue;
        const q = Number(valeur(row.getCell(cQte)));
        if (!Number.isFinite(q)) continue;
        quantites.set(ref, (quantites.get(ref) ?? 0) + q);
        lignes++;
      }
      return { quantites, lignes };
    }
  }
  throw new Error('colonnes ITEM_NUMBER et TOTAL_TRANSACTION_QUANTITY introuvables');
}

// Données à jour : relues seulement si le fichier a changé. Un fichier en cours d'écriture (illisible) garde les
// chiffres de la lecture précédente, avec l'erreur.
async function situationWip() {
  const chemin = cheminFichier();
  if (!chemin || !fs.existsSync(chemin)) {
    cache = null;
    // fichier sur un partage réseau introuvable : souvent les droits du compte qui fait tourner le serveur (SYSTEM)
    if (chemin && estPartage(chemin)) {
      return { disponible: false, message: `Fichier Oracle du WIP P1 introuvable : ${chemin} (chemin, réseau, ou droits de lecture du compte du serveur sur le partage).` };
    }
    return { disponible: false, message: 'Fichier Oracle du WIP P1 absent du serveur (dossier backend/oracle).' };
  }
  const st = fs.statSync(chemin);
  if (!cache || cache.chemin !== chemin || cache.mtimeMs !== st.mtimeMs || cache.size !== st.size) {
    try {
      const { quantites, lignes } = await lireFichier(chemin);
      cache = { chemin, mtimeMs: st.mtimeMs, size: st.size, lu_le: new Date(), quantites, lignes, erreur: null };
    } catch (err) {
      if (!cache || cache.chemin !== chemin) {
        return { disponible: false, message: `Fichier Oracle du WIP P1 illisible : ${err.message}` };
      }
      cache = { ...cache, mtimeMs: st.mtimeMs, size: st.size, erreur: err.message };
    }
  }
  return {
    disponible: true,
    fichier: path.basename(cache.chemin),
    modifie_le: new Date(cache.mtimeMs).toISOString(),
    references: cache.quantites.size,
    erreur: cache.erreur,
    quantites: cache.quantites,
  };
}

// La quantité Oracle 02_WIP_P1 d'une référence (null : référence absente du fichier)
async function quantiteWip(reference) {
  const s = await situationWip();
  if (!s.disponible) return { ...s, quantite: null };
  const { quantites, ...infos } = s;
  const ref = normaliser(reference);
  return { ...infos, quantite: quantites.has(ref) ? quantites.get(ref) : null };
}

// Références du fichier qui contiennent le texte (aide à la recherche)
async function referencesWip(texte, max = 10) {
  const s = await situationWip();
  if (!s.disponible) return [];
  const q = normaliser(texte);
  return [...s.quantites.keys()].filter((r) => r.includes(q)).sort((a, b) => Number(b.startsWith(q)) - Number(a.startsWith(q)) || a.localeCompare(b)).slice(0, max);
}

// ---------- Actualiser (2026-12-22) ----------
// « Actualiser depuis Oracle » : le serveur lance src/actualiser-oracle.ps1 (Excel, « Actualiser tout » de la requête
// Power Query du fichier, connexion ODBC KABLEM_PROD). Oracle ne répond pas (serveur hors du réseau de l'entreprise) :
// rien n'est touché, le message le dit. Le fichier actualisé est d'abord lu en entier : un fichier illisible n'est
// jamais posé. Le fichier n'est jamais remplacé depuis l'application (seul l'administrateur du serveur y accède).
const { spawn } = require('child_process');
const os = require('os');
const SCRIPT = path.join(__dirname, 'actualiser-oracle.ps1');
// Fichier sur un partage réseau (\\serveur\partage\…), tenu à jour par l'informatique : l'application le lit seulement.
// ORACLE_ACTUALISER=relire dans backend/.env donne le même comportement pour un fichier local.
const estReseau = (chemin) => /^(\\\\|\/\/)/.test(String(chemin ?? ''));
function estPartage(chemin) {
  return estReseau(chemin) || String(process.env.ORACLE_ACTUALISER ?? '').trim().toLowerCase() === 'relire';
}
// journal de la dernière actualisation : à côté du fichier, sauf sur le réseau (jamais rien écrit dessus) : backend/oracle
const JOURNAL = () => path.join(estReseau(cible()) ? DOSSIER : path.dirname(cible()), 'actualisation-oracle.json');
const DUREE_MAX_MS = 4 * 60 * 1000;
let enCours = null; // promesse de l'actualisation en cours (une seule à la fois)

function lireJournal() {
  try {
    return JSON.parse(fs.readFileSync(JOURNAL(), 'utf8'));
  } catch {
    return null;
  }
}
function ecrireJournal(j) {
  try {
    fs.mkdirSync(path.dirname(JOURNAL()), { recursive: true });
    fs.writeFileSync(JOURNAL(), JSON.stringify(j, null, 2));
  } catch { /* le journal n'est qu'une information */ }
  return j;
}

// État pour la page : le fichier lu et la dernière actualisation (réussie ou non)
async function etatOracle() {
  const s = await situationWip();
  const { quantites, ...infos } = s;
  // partage : fichier tenu à jour par l'informatique, le bouton ne fait que le relire
  return { ...infos, partage: estPartage(cible()), actualisation: lireJournal(), en_cours: !!enCours };
}

// Lance le script PowerShell ; renvoie { ok, code, message } (remplaçable dans les tests)
const outils = {
  lancerScript(fichier, sortie) {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') return resolve({ ok: false, code: 'systeme', message: "L'actualisation depuis Oracle demande un serveur Windows avec Excel." });
      const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-Fichier', fichier, '-Sortie', sortie,
        ...(process.env.ORACLE_DSN ? ['-Dsn', process.env.ORACLE_DSN] : [])], { windowsHide: true });
      let sortieTexte = '';
      let excelPid = 0;
      ps.stdout.on('data', (d) => {
        sortieTexte += d.toString('utf8');
        const m = sortieTexte.match(/PID:(\d+)/);
        if (m) excelPid = Number(m[1]);
      });
      ps.stderr.on('data', (d) => { sortieTexte += d.toString('utf8'); });
      const minuterie = setTimeout(() => {
        ps.kill();
        if (excelPid) spawn('taskkill', ['/PID', String(excelPid), '/F'], { windowsHide: true });
        resolve({ ok: false, code: 'delai', message: "Oracle ou Excel n'a pas répondu en 4 minutes : réessayez plus tard." });
      }, DUREE_MAX_MS);
      ps.on('close', () => {
        clearTimeout(minuterie);
        const json = sortieTexte.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
        try {
          resolve(JSON.parse(json));
        } catch {
          resolve({ ok: false, code: 'script', message: `Actualisation impossible : ${sortieTexte.trim().slice(-300) || 'pas de réponse du script'}` });
        }
      });
    });
  },
};

// Pose un nouveau fichier (déjà écrit dans `temporaire`) à la place de l'actuel, après l'avoir lu en entier
async function poser(temporaire, cible) {
  let lu;
  try {
    lu = await lireFichier(temporaire);
  } catch (err) {
    fs.rmSync(temporaire, { force: true });
    throw Object.assign(new Error(`Fichier refusé : ${err.message}. Il faut l'extraction Oracle (ITEM_NUMBER, TOTAL_TRANSACTION_QUANTITY).`), { status: 400 });
  }
  if (!lu.lignes) {
    fs.rmSync(temporaire, { force: true });
    throw Object.assign(new Error('Fichier refusé : aucune ligne 02_WIP_P1 dedans.'), { status: 400 });
  }
  try {
    try {
      fs.renameSync(temporaire, cible);
    } catch (err) {
      if (err.code !== 'EXDEV') throw err;
      // autre disque : copie puis suppression du temporaire
      fs.copyFileSync(temporaire, cible);
      fs.rmSync(temporaire, { force: true });
    }
  } catch (err) {
    fs.rmSync(temporaire, { force: true });
    throw Object.assign(new Error(err.code === 'EBUSY' || err.code === 'EPERM'
      ? 'Le fichier Oracle est ouvert sur le serveur (Excel) : fermez-le puis réessayez.' : `Fichier non remplacé : ${err.message}`), { status: 409 });
  }
  cache = null; // relu à la prochaine demande
  return lu;
}

// Fichier à remplacer : l'actuel, sinon backend/oracle/02 WIP P1.xlsx (ou ORACLE_WIP_P1)
const cible = () => cheminFichier() ?? path.join(DOSSIER, '02 WIP P1.xlsx');

async function actualiserDepuisOracle(utilisateur) {
  if (enCours) return enCours;
  enCours = (async () => {
    const fichier = cheminFichier();
    const quand = new Date().toISOString();
    if (fichier && estPartage(fichier)) {
      // Fichier tenu à jour par l'informatique : on le relit tel quel, sans Excel et sans rien écrire dessus.
      cache = null;
      const s = await situationWip();
      if (!s.disponible || s.erreur) {
        return ecrireJournal({ le: quand, ok: false, mode: 'relire', par: utilisateur, message: s.erreur ? `Fichier illisible : ${s.erreur}` : s.message });
      }
      const date = new Date(s.modifie_le).toLocaleString('fr-FR', { timeZone: 'Africa/Tunis' });
      return ecrireJournal({ le: quand, ok: true, mode: 'relire', par: utilisateur, lignes: cache?.lignes, message: `Fichier relu : données du ${date} · ${s.references} références.` });
    }
    if (!fichier || !fs.existsSync(fichier)) {
      return ecrireJournal({ le: quand, ok: false, mode: 'oracle', par: utilisateur, message: 'Pas de fichier Oracle sur le serveur (dossier backend/oracle) : il contient la requête vers Oracle.' });
    }
    const temporaire = path.join(os.tmpdir(), `kablem-oracle-${process.pid}-${Date.now()}.xlsx`);
    const r = await outils.lancerScript(fichier, temporaire);
    if (!r.ok) {
      fs.rmSync(temporaire, { force: true });
      return ecrireJournal({ le: quand, ok: false, mode: 'oracle', par: utilisateur, code: r.code, message: r.message });
    }
    try {
      const lu = await poser(temporaire, fichier);
      return ecrireJournal({ le: quand, ok: true, mode: 'oracle', par: utilisateur, lignes: lu.lignes, message: `Actualisé depuis Oracle : ${lu.quantites.size} références.` });
    } catch (err) {
      return ecrireJournal({ le: quand, ok: false, mode: 'oracle', par: utilisateur, message: err.message });
    }
  })();
  try {
    return await enCours;
  } finally {
    enCours = null;
  }
}

module.exports = { situationWip, quantiteWip, referencesWip, normaliser, SOUS_INVENTAIRE, etatOracle, actualiserDepuisOracle, outils };
