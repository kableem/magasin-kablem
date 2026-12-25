// « Produit non conforme » sur le mobile (migration 061, décision du 2026-12-24).
// À l'import on pointe tous les produits, mais on ne range pas tout : un produit douteux va en attente du contrôle MP.
// Un produit déjà dans le magasin peut aussi être retiré et posé en zone rouge (peut-être non conforme) ou au magasin
// export. Les 3 zones (plan.js, ZONES_NC) : NC-CQ « Attente contrôle MP », NC-ROUGE « Zone rouge », NC-EXPORT
// « Magasin export ». Tout est souple : d'une zone à une autre, ou retour au magasin (le magasinier scanne
// l'emplacement de son choix : aucune suggestion, mais les règles du magasin sont contrôlées comme dans « Ranger le
// magasin »). Le produit reste dans la gestion de stock, avec sa zone comme emplacement ; sa place du magasin est
// libérée ; il est bloqué pour toutes les sorties (export, demande, sortie urgente) et n'est pas compté dans 02_MP.
// Magasin : magasinier, chef de magasin, administrateur. Chaque opération est notée au journal (contrôle
// « non_conforme », ou « rangement » pour un produit d'import posé directement en zone : l'avancement de l'import le
// compte comme rangé) et dans l'historique des emplacements (origine « non_conforme »), avec le matricule.
// Toujours un produit à la fois (décision du 2026-12-24) : le ticket d'un produit, ou l'étiquette d'un carton (le
// carton entier : une cosse n'en sort que par l'export) ; jamais toute une palette ni tout un emplacement.
//
//   GET  /api/mobile/non-conforme/zones                 les 3 zones et leurs produits
//   GET  /api/mobile/non-conforme/produit?qr=           où est ce produit (ticket, étiquette de carton) : départs possibles
//   POST /api/mobile/non-conforme/deplacer  { uuid, qr, depuis, vers, commentaire? }
//        depuis : emplacement ou zone où est le produit, null = pointé à l'import, pas encore rangé ;
//        vers : code d'une zone, ou étiquette d'un emplacement du magasin (retour au magasin)
//   GET  /api/mobile/non-conforme/mes-mouvements        mes opérations du jour
const express = require('express');
const db = require('../db');
const R = require('../rangement');
const P = require('../palettes-cosses');
const K = require('../deplacer-cartons');
const D = require('../descentes');
const { poserQuantite, produitsNonConformes } = require('./stock');
const { capaciteTampon } = require('../parametres');
const { enregistrerMouvements } = require('../historique');
const { lireTicket, lireEmplacement, lotsDuTicket, messageIllisible } = require('../ticket');
const { estZoneNc, nomEmplacement } = require('../plan');
const M = require('./mobile').outils;
const G = require('./mobile-ranger').outils;

const router = express.Router();
const CONTROLE = 'non_conforme';
const refus = (status, message) => Object.assign(new Error(message), { status });
const pluriel = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;
const RIEN = "Rien n'est enregistré.";
const commentaireDe = (v) => String(v ?? '').trim().slice(0, 200) || null;
// « l'import », « Zone rouge », ou le code (remplacé par le numéro de l'étiquette dans la réponse)
const lieu = (code) => (code ? nomEmplacement(code) : "l'import");

// Zone (code NC-…) ou étiquette d'un emplacement du magasin ; null si inconnu
async function lireLieu(connexion, brut) {
  const texte = String(brut ?? '').trim().toUpperCase();
  if (estZoneNc(texte)) return { code: texte, zone: true };
  const code = lireEmplacement(brut);
  if (code && R.emplacementValide(code, await capaciteTampon(connexion))) return { code, zone: false };
  return null;
}

const refuser = (connexion, req, donnees) => M.enregistrer(connexion, req, CONTROLE, 'deplacement_refuse', { ...donnees, message: `${donnees.message.replace(/\.$/, '')}. ${RIEN}` });

// Mouvement de l'historique des emplacements (origine non_conforme)
const mouvement = (req, ligne, quantite, depuis, vers, commentaire, extra = {}) => ({
  origine: 'non_conforme', ligne: { ...ligne, reception_id: ligne.reception_id ?? ligne.id }, quantite, depuis, vers, motif: null,
  commentaire, utilisateurId: req.utilisateur.id, ...extra,
});

// Message d'une opération réussie
function messageFait(quoi, depuis, vers) {
  if (vers.zone) return `${quoi} : ${lieu(depuis)} → ${nomEmplacement(vers.code)}. Bloqué pour les sorties.`;
  return `${quoi} remis dans le magasin : ${lieu(depuis)} → ${vers.code}. Il peut de nouveau sortir.`;
}

// Contrôles communs à tout déplacement de produit (déjà en stock)
function refusTrajet(depuis, vers) {
  if (depuis === vers.code) return `Le produit est déjà en ${lieu(vers.code)}`;
  if (!estZoneNc(depuis) && !vers.zone) return "Ce produit n'est pas non conforme : pour le déplacer dans le magasin, utilisez « Ranger le magasin »";
  return null;
}

// Palette de cosses (ou de connecteurs) déjà posée dans la zone : les cartons non conformes s'y ajoutent
async function paletteDeLaZone(connexion, zone, famille) {
  const [[p]] = await connexion.query(
    "SELECT id, import_id, numero, famille, descendue_par FROM palettes_cosses WHERE emplacement = ? AND statut = 'rangee' AND COALESCE(famille, 'cosse') = ? ORDER BY id LIMIT 1 FOR UPDATE",
    [zone, famille]
  );
  return p ?? null;
}

// Palette qui n'a plus rien (ni carton, ni produit reçu, ni stock) : elle disparaît
async function supprimerPaletteVide(connexion, paletteId) {
  if (!paletteId) return;
  const [[{ cartons }]] = await connexion.query('SELECT COUNT(*) AS cartons FROM cartons WHERE palette_id = ?', [paletteId]);
  const [[{ cosses }]] = await connexion.query("SELECT COUNT(*) AS cosses FROM controles_mobile WHERE palette_cosses_id = ? AND controle = 'reception'", [paletteId]);
  const [[{ stock }]] = await connexion.query('SELECT COUNT(*) AS stock FROM placements WHERE palette_cosses_id = ? AND quantite > 0', [paletteId]);
  if (!Number(cartons) && !Number(cosses) && !Number(stock)) await connexion.query('DELETE FROM palettes_cosses WHERE id = ?', [paletteId]);
}

// Le colis quitte sa palette (cosse séparée, connecteur, bobine) : il devient un produit seul. Renvoie la palette quittée.
async function detacherDeSaPalette(connexion, cle) {
  if (!cle) return null;
  const [[c]] = await connexion.query(
    "SELECT palette_cosses_id FROM controles_mobile WHERE ticket = ? AND controle = 'reception' AND palette_cosses_id IS NOT NULL ORDER BY id LIMIT 1",
    [cle]
  );
  if (!c) return null;
  await connexion.query("UPDATE controles_mobile SET palette_cosses_id = NULL WHERE ticket = ? AND controle IN ('reception', 'rangement')", [cle]);
  return c.palette_cosses_id;
}

// Contrôle de réception d'un colis : sa ligne d'import, son carton et sa palette éventuels
async function receptionDuColis(connexion, cle) {
  if (!cle) return null;
  const [[c]] = await connexion.query(
    `SELECT c.reception_id, c.carton_id, ca.numero AS carton_numero, c.palette_cosses_id, pc.numero AS palette_numero, pc.statut AS statut_palette, pc.emplacement AS emplacement_palette
     FROM controles_mobile c LEFT JOIN cartons ca ON ca.id = c.carton_id LEFT JOIN palettes_cosses pc ON pc.id = c.palette_cosses_id
     WHERE c.ticket = ? AND c.controle = 'reception' AND c.resultat IN ('conforme', 'ecart_quantite') ORDER BY c.id LIMIT 1`,
    [cle]
  );
  return c ?? null;
}

// ---------- Lecture : où est le produit ? ----------

// Carton (étiquette de carton de cosses ou de sachets, ticket d'un carton de connecteurs sur palette)
async function decrireCarton(connexion, k) {
  if (k.inconnu) throw refus(404, "Étiquette de carton inconnue : rescannez l'étiquette du carton.");
  const connecteur = K.familleCarton(k) === 'connecteur';
  const base = { quoi: 'carton', nom: K.nomCarton(k), reference: k.reference, lot: k.lot, colis: k.connecteur ? k.numero : null, type: connecteur ? 'connecteur' : 'cosse', taille_bobine: null };
  if (k.statut === 'range' && k.emplacement) {
    const etat = await K.etatCarton(connexion, k);
    if (etat.refus) throw refus(409, etat.refus);
    const zone = estZoneNc(k.emplacement);
    return {
      ...base, etat: zone ? 'non_conforme' : 'stock', produits: etat.restantes.length,
      departs: [{ code: k.emplacement, nom: nomEmplacement(k.emplacement), quantite: etat.restantes.length, zone }],
    };
  }
  // pas encore rangé : sur une palette de l'import (terminée), qu'il quittera seul
  if (k.statut === 'ouvert') throw refus(409, `${K.nomCarton(k)} est encore ouvert à la réception : terminez-le d'abord.`);
  const [[p]] = k.palette_id ? await connexion.query(`${P.SELECT_PALETTE} WHERE p.id = ?`, [k.palette_id]) : [[null]];
  if (!p) throw refus(409, `${K.nomCarton(k)} n'est sur aucune palette : appelez le chef.`);
  if (p.statut === 'ouverte') throw refus(409, `La palette n° ${p.numero} est encore ouverte à la réception : touchez « Terminer la palette », puis recommencez.`);
  const [[imp]] = await connexion.query('SELECT numero_livraison FROM imports WHERE id = ?', [p.import_id]);
  const n = k.connecteur ? 1 : (await D.cossesRestantes(connexion, k.id)).length;
  return {
    ...base, etat: 'import', produits: n, import: imp?.numero_livraison ?? `import n° ${p.import_id}`,
    departs: [{ code: null, nom: "Pointé à l'import, pas encore rangé", quantite: n, zone: false }],
  };
}

// Colis (ticket) : places du stock de sa référence et de son lot, sa place exacte s'il est suivi, ou à ranger (import)
async function decrireColis(connexion, ticket) {
  if (await G.colisSorti(connexion, ticket.cle)) throw refus(409, `Le colis n° ${ticket.colis} de ${ticket.reference} est déjà sorti vers la production.`);
  const [places] = await connexion.query(
    `SELECT p.emplacement AS code, SUM(p.quantite) AS quantite, MIN(r.type) AS type, MIN(r.taille_bobine) AS taille_bobine
     FROM placements p JOIN receptions r ON r.id = p.reception_id
     WHERE UPPER(TRIM(r.reference)) = ? AND TRIM(r.lot) IN (?) AND p.quantite > 0 AND p.emplacement IS NOT NULL
     GROUP BY p.emplacement ORDER BY p.emplacement`,
    [ticket.reference, lotsDuTicket(ticket)]
  );
  const recu = await receptionDuColis(connexion, ticket.cle);
  if (recu?.carton_id) throw refus(409, `Cette cosse est dans le carton n° ${recu.carton_numero} : scannez l'étiquette du carton.`);
  const base = { quoi: 'colis', nom: `${ticket.reference}${ticket.colis ? ` · colis n° ${ticket.colis}` : ''}`, reference: ticket.reference, lot: ticket.lot, colis: ticket.colis };
  const depart = (code, quantite) => ({ code, nom: nomEmplacement(code), quantite: Number(quantite), zone: estZoneNc(code) });
  const connu = await G.placeDuColis(connexion, ticket.cle);
  let departs = connu ? [depart(connu.emplacement, 1)] : places.map((p) => depart(p.code, ticket.cle ? 1 : p.quantite));
  // pointé à l'import, pas encore rangé (ou sur une palette de l'import pas encore rangée : il la quittera seul)
  let aRanger = null;
  if (!connu) {
    const t = await M.ticketARanger(connexion, ticket);
    if (t.palette && recu?.statut_palette !== 'rangee') {
      if (recu?.statut_palette === 'ouverte') throw refus(409, `La palette n° ${recu.palette_numero} est encore ouverte à la réception : touchez « Terminer la palette », puis recommencez.`);
      aRanger = { ligne: null, n: 1 };
    } else if (t.aRanger) {
      aRanger = { ligne: t.aRanger[0], n: ticket.cle ? 1 : null };
    }
    // colis suivi qui n'est pas encore rangé : il n'est à aucune place du stock
    if (aRanger && ticket.cle) departs = [];
  }
  if (aRanger) departs.push({ code: null, nom: "Pointé à l'import, pas encore rangé", quantite: aRanger.n, zone: false });
  if (!departs.length) throw refus(404, `${ticket.reference} lot ${ticket.lot} n'est ni en stock ni à ranger : rien à faire.`);
  const ligne = aRanger?.ligne;
  const [[r]] = recu ? await connexion.query('SELECT type, taille_bobine FROM receptions WHERE id = ?', [recu.reception_id]) : [[null]];
  const etat = departs.every((d) => d.zone) ? 'non_conforme' : departs.every((d) => d.code === null) ? 'import' : 'stock';
  return {
    ...base, etat, produits: 1,
    type: r?.type ?? ligne?.type ?? places[0]?.type ?? null, taille_bobine: r?.taille_bobine ?? ligne?.taille_bobine ?? places[0]?.taille_bobine ?? null,
    import: ligne?.numero_livraison ?? null, departs,
  };
}

// ---------- Produit déjà en stock (emplacement du magasin ou zone) ----------

async function deplacerColis(connexion, req, ticket, depuis, vers, commentaire) {
  const base = { reference: ticket.reference, lot: ticket.lot, ticket: ticket.cle, quantite_ticket: 1, emplacements_prevus: [{ code: depuis }], emplacement_scanne: vers.code };
  const erreurTrajet = refusTrajet(depuis, vers);
  if (erreurTrajet) return refuser(connexion, req, { ...base, message: erreurTrajet });
  if (await G.colisSorti(connexion, ticket.cle)) return refuser(connexion, req, { ...base, message: `Le colis n° ${ticket.colis} est déjà sorti vers la production : il n'est plus dans le magasin` });
  const recu = await receptionDuColis(connexion, ticket.cle);
  if (recu?.carton_id) return refuser(connexion, req, { ...base, message: `Cette cosse est dans le carton n° ${recu.carton_numero} : scannez l'étiquette du carton` });
  const connu = await G.placeDuColis(connexion, ticket.cle);
  if (connu && connu.emplacement !== depuis) {
    return refuser(connexion, req, { ...base, message: `Le colis n° ${ticket.colis} est en ${lieu(connu.emplacement)}, pas en ${lieu(depuis)}` });
  }
  const contenu = await G.contenuDe(connexion, depuis, true);
  const lots = lotsDuTicket(ticket);
  const ligne = contenu.find((l) => (connu ? l.id === connu.reception_id : l.reference.trim().toUpperCase() === ticket.reference && lots.includes(l.lot.trim())));
  if (!ligne) return refuser(connexion, req, { ...base, message: `${ticket.reference} lot ${ticket.lot} n'est pas en ${lieu(depuis)}` });
  if (ligne.palette_cosses_id && !ticket.cle) {
    return refuser(connexion, req, { ...base, ligne, message: `Ce ticket n'a pas de n° de colis et le produit est sur une palette : l'application ne peut pas savoir lequel part. Faites d'abord corriger son ticket (Correction des tickets)` });
  }
  // produit d'une palette dont le ticket n'est pas connu (carton de cosses de la session « Gestion de stock ») : il ne
  // quitte pas sa palette seul
  if (ligne.palette_cosses_id && !recu) {
    return refuser(connexion, req, {
      ...base, ligne, message: ligne.type === 'cosse'
        ? `Cette cosse est dans un carton de la palette n° ${ligne.palette_numero} : scannez l'étiquette du carton`
        : `Ce produit est sur la palette n° ${ligne.palette_numero} mais son ticket n'est pas connu : appelez le chef`,
    });
  }
  if (!estZoneNc(depuis)) {
    const sortie = await K.sortieSurLeParcours(connexion, depuis, [ligne.id]);
    if (sortie) return refuser(connexion, req, { ...base, ligne, message: `${ticket.reference} est sur le parcours d'une sortie en cours (${sortie.quantite} × ${sortie.reference}) : attendez la fin ou l'annulation de cette sortie` });
  }
  if (!vers.zone) {
    // retour au magasin : les règles du magasin (niveau, taille, capacité, places réservées), comme « Ranger le magasin »
    const erreur = await G.refusDestination(connexion, [{ ...ligne, quantite: 1 }], vers.code, new Map());
    if (erreur) return refuser(connexion, req, { ...base, ligne, message: `${erreur.replace(/\.$/, '')}. Choisissez un autre emplacement` });
  }
  await G.deplacer(connexion, ligne, depuis, vers.code, 1);
  let quittee = null;
  if (ticket.cle) {
    quittee = await detacherDeSaPalette(connexion, ticket.cle);
    // le colis est suivi : sa place (zone ou emplacement) est connue pour la suite
    await connexion.query(
      `INSERT INTO affectations_colis (reception_id, ticket, colis, emplacement, range_le) VALUES (?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE emplacement = VALUES(emplacement), range_le = COALESCE(range_le, NOW())`,
      [ligne.id, ticket.cle, ticket.colis ?? 0, vers.code]
    );
    await connexion.query('UPDATE inventaire_scans SET emplacement = ? WHERE ticket = ?', [vers.code, ticket.cle]);
    await connexion.query('UPDATE retours_wip SET emplacement = ? WHERE ticket = ? AND date_sortie IS NULL', [vers.code, ticket.cle]);
  }
  await supprimerPaletteVide(connexion, quittee);
  const libre = !(await G.contenuDe(connexion, depuis)).length;
  await enregistrerMouvements(connexion, [mouvement(req, ligne, 1, depuis, vers.code, commentaire, { colis: ticket.colis, depuisLiberee: libre && !estZoneNc(depuis) })]);
  const quoi = `${ticket.reference}${ticket.colis ? ` (colis n° ${ticket.colis})` : ''}`;
  return M.enregistrer(connexion, req, CONTROLE, 'deplace', {
    ...base, ligne, message: messageFait(quoi, depuis, vers),
    extra: { non_conforme: { depuis, vers: vers.code, zone: vers.zone, depuis_libre: libre } },
  });
}

async function deplacerCarton(connexion, req, k, vers, commentaire) {
  const depuis = k.emplacement;
  const base = { reference: k.reference, lot: k.lot, carton_id: k.id, ticket: k.cle ?? null, emplacement_scanne: vers.code, emplacements_prevus: [{ code: depuis }] };
  const erreurTrajet = refusTrajet(depuis, vers);
  if (erreurTrajet) return refuser(connexion, req, { ...base, message: erreurTrajet });
  const etat = await K.etatCarton(connexion, k);
  if (etat.refus) return refuser(connexion, req, { ...base, message: etat.refus });
  const famille = K.familleCarton(k);
  let arrivee;
  if (vers.zone) {
    arrivee = { palette: await paletteDeLaZone(connexion, vers.code, famille) };
  } else {
    arrivee = await K.arriveePourCartons(connexion, vers.code, famille);
    if (arrivee.refus) return refuser(connexion, req, { ...base, message: `${arrivee.refus.replace(/\.$/, '')}. Choisissez un autre emplacement` });
  }
  const r = await K.deplacerCartons(connexion, [{ k, restantes: etat.restantes }], vers.code, arrivee, req.utilisateur.id, { origine: 'non_conforme', motif: null, note: commentaire });
  if (k.connecteur) await connexion.query('UPDATE affectations_colis SET emplacement = ? WHERE ticket = ?', [vers.code, k.cle]);
  return M.enregistrer(connexion, req, CONTROLE, 'deplace', {
    ...base, quantite_ticket: r.nbCosses, message: messageFait(`${K.nomCarton(k)} (${r.texte})`, depuis, vers),
    extra: { non_conforme: { depuis, vers: vers.code, zone: vers.zone, depuis_libre: r.liberes.includes(depuis) } },
  });
}

// ---------- Produit pointé à l'import, pas encore rangé : il entre au stock directement dans la zone ----------

// Mouvements « import → zone » des produits entrés au stock (une ligne par ligne d'import)
async function mouvementsImport(connexion, req, parLigne, zone, commentaire) {
  const ids = [...parLigne.keys()];
  if (!ids.length) return;
  const [lignes] = await connexion.query('SELECT id, reference, lot, type, taille_bobine FROM receptions WHERE id IN (?)', [ids]);
  await enregistrerMouvements(connexion, lignes.map((l) => mouvement(req, l, parLigne.get(l.id), null, zone, commentaire)));
}

// Colis (ticket) : comme le rangement libre (routes/mobile.js, rangerLibre), mais dans la zone, sans règle de place
async function colisDImport(connexion, req, ticket, vers, commentaire) {
  const base = { reference: ticket.reference, lot: ticket.lot, ticket: ticket.cle, quantite_ticket: 1, emplacement_scanne: vers.code };
  if (!vers.zone) return refuser(connexion, req, { ...base, message: "Un produit pas encore rangé va dans une zone non conforme. Pour le ranger dans le magasin, utilisez Import → Rangement" });
  let t = await M.ticketARanger(connexion, ticket, vers.code);
  let quittee = null;
  if (t.palette) {
    const [[p]] = await connexion.query(`${P.SELECT_PALETTE} WHERE p.id = ? FOR UPDATE`, [t.palette.id]);
    if (p.statut === 'rangee') return refuser(connexion, req, { ...base, message: `Ce produit est déjà rangé avec sa palette en ${lieu(p.emplacement)} : choisissez cet emplacement comme départ` });
    if (p.statut === 'ouverte') return refuser(connexion, req, { ...base, message: `La palette n° ${p.numero} est encore ouverte à la réception : touchez « Terminer la palette », puis recommencez` });
    // le colis quitte sa palette (pas encore rangée) et va seul dans la zone
    quittee = await detacherDeSaPalette(connexion, ticket.cle);
    t = await M.ticketARanger(connexion, ticket, vers.code);
  }
  if (t.refus) return refuser(connexion, req, { ...base, ...t.refus[1], emplacement_scanne: vers.code, message: t.refus[1].message });
  const ligne = t.aRanger[0];
  const donnees = { ...t.base, ligne, quantite_attendue: ligne.attendue, emplacements_prevus: [], emplacement_scanne: vers.code };
  if (!ticket.cle && ligne.statut_import !== 'ajoute') {
    return refuser(connexion, req, { ...donnees, message: `L'import n° ${ligne.import_id} n'est pas encore ajouté au stock dans l'application web : demandez au responsable de l'ajouter, puis rescannez` });
  }
  const [[aff]] = ticket.cle ? await connexion.query('SELECT * FROM affectations_colis WHERE ticket = ? FOR UPDATE', [ticket.cle]) : [[null]];
  const { source, n } = aff?.palette_id ? { source: null, n: 1 } : await M.sourceLibre(connexion, ligne, ticket, vers.code);
  if (!n) return refuser(connexion, req, { ...donnees, message: `${ticket.reference} lot ${ticket.lot} est déjà entièrement rangé` });
  await poserQuantite(connexion, ligne.id, vers.code, n);
  if (!aff?.palette_id) {
    // la place prévue par le plan est libérée ; la zone reçoit le produit (rangé)
    if (source) {
      await connexion.query('UPDATE plans_rangement SET quantite = quantite - ? WHERE id = ?', [n, source.id]);
      await connexion.query('DELETE FROM plans_rangement WHERE id = ? AND quantite <= 0 AND ranges = 0', [source.id]);
    }
    await connexion.query(
      `INSERT INTO plans_rangement (reception_id, emplacement, quantite, ranges) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE quantite = quantite + VALUES(quantite), ranges = ranges + VALUES(ranges)`,
      [ligne.id, vers.code, n, n]
    );
  }
  if (aff) {
    await connexion.query('UPDATE affectations_colis SET emplacement = ?, range_le = NOW() WHERE id = ?', [vers.code, aff.id]);
    if (aff.palette_id) {
      const [[{ reste }]] = await connexion.query('SELECT COUNT(*) AS reste FROM affectations_colis WHERE palette_id = ? AND range_le IS NULL', [aff.palette_id]);
      if (!Number(reste)) await connexion.query("UPDATE palettes_reception SET statut = 'rangee', date_rangee = NOW() WHERE id = ? AND statut = 'terminee'", [aff.palette_id]);
    }
  } else if (ticket.cle) {
    await connexion.query('INSERT INTO affectations_colis (reception_id, ticket, colis, emplacement, range_le) VALUES (?, ?, ?, ?, NOW())', [ligne.id, ticket.cle, ticket.colis, vers.code]);
  }
  await supprimerPaletteVide(connexion, quittee);
  await mouvementsImport(connexion, req, new Map([[ligne.id, n]]), vers.code, commentaire);
  const quoi = ticket.cle ? ` (colis n° ${ticket.colis})` : n > 1 ? ` (×${n})` : '';
  // contrôle « rangement » : l'avancement de l'import compte ce produit comme rangé (dans la zone)
  return M.enregistrer(connexion, req, 'rangement', 'bon_emplacement', {
    ...donnees, emplacements_prevus: [{ code: vers.code, quantite: n }],
    message: `${ticket.reference} lot ${ticket.lot}${quoi} pointé à l'import → ${nomEmplacement(vers.code)} : entré au stock, bloqué pour les sorties.`,
    extra: { non_conforme: { depuis: null, vers: vers.code, zone: true, depuis_libre: false } },
  });
}

// Carton de l'import pas encore rangé : il quitte seul sa palette pour une palette de la zone
async function cartonDImport(connexion, req, k, qr, vers, commentaire) {
  const base = { reference: k.reference, lot: k.lot, carton_id: k.id, ticket: k.cle ?? null, emplacement_scanne: vers.code };
  if (!vers.zone) return refuser(connexion, req, { ...base, message: "Un produit pas encore rangé va dans une zone non conforme. Pour le ranger dans le magasin, utilisez Import → Rangement" });
  if (k.connecteur) {
    // carton de connecteurs (son ticket) : comme un colis
    return colisDImport(connexion, req, lireTicket(qr), vers, commentaire);
  }
  if (k.statut === 'ouvert') return refuser(connexion, req, { ...base, message: `${K.nomCarton(k)} est encore ouvert à la réception : terminez-le d'abord` });
  if (!k.palette_id) return refuser(connexion, req, { ...base, message: `${K.nomCarton(k)} n'est sur aucune palette : appelez le chef` });
  const [[p]] = await connexion.query(`${P.SELECT_PALETTE} WHERE p.id = ? FOR UPDATE`, [k.palette_id]);
  if (p.statut === 'ouverte') return refuser(connexion, req, { ...base, message: `La palette n° ${p.numero} est encore ouverte à la réception : touchez « Terminer la palette », puis recommencez` });
  if (p.statut === 'rangee') return refuser(connexion, req, { ...base, message: `${K.nomCarton(k)} est déjà rangé avec sa palette` });
  const cosses = await D.cossesRestantes(connexion, k.id);
  if (!cosses.length) return refuser(connexion, req, { ...base, message: `${K.nomCarton(k)} est vide` });
  const famille = K.familleCarton(k);
  const palette = (await paletteDeLaZone(connexion, vers.code, famille)) ?? (await K.nouvellePalette(connexion, k.import_id, vers.code, req.utilisateur.id, famille));
  const parLigne = new Map();
  for (const x of cosses) parLigne.set(x.reception_id, (parLigne.get(x.reception_id) ?? 0) + 1);
  for (const [receptionId, n] of parLigne) {
    await connexion.query(
      `INSERT INTO placements (reception_id, emplacement, quantite, carton_id, palette_cosses_id) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE carton_id = IF(carton_id <=> VALUES(carton_id), carton_id, NULL), quantite = quantite + VALUES(quantite), palette_cosses_id = VALUES(palette_cosses_id)`,
      [receptionId, vers.code, n, k.id, palette.id]
    );
  }
  await connexion.query("UPDATE cartons SET palette_id = ?, statut = 'range', emplacement = ?, date_rangement = NOW() WHERE id = ?", [palette.id, vers.code, k.id]);
  await connexion.query("UPDATE controles_mobile SET palette_cosses_id = ? WHERE carton_id = ? AND controle = 'reception'", [palette.id, k.id]);
  await supprimerPaletteVide(connexion, p.id);
  await mouvementsImport(connexion, req, parLigne, vers.code, [`Carton n° ${k.numero}`, commentaire].filter(Boolean).join(' · '));
  // un contrôle de rangement par cosse : l'avancement de l'import les compte (le premier porte la réponse)
  const [premiere, ...autres] = cosses;
  const reponse = await M.enregistrer(connexion, req, 'rangement', 'bon_emplacement', {
    ...base, reception_id: premiere.reception_id, import_id: k.import_id, ticket: premiere.ticket, palette_cosses_id: palette.id,
    quantite_ticket: cosses.length, emplacements_prevus: [{ code: vers.code, quantite: cosses.length }],
    message: `${K.nomCarton(k)} (${pluriel(cosses.length, 'cosse')}) pointé à l'import → ${nomEmplacement(vers.code)} : entré au stock, bloqué pour les sorties.`,
    extra: { non_conforme: { depuis: null, vers: vers.code, zone: true, depuis_libre: false } },
  });
  for (const x of autres) {
    await connexion.query(
      `INSERT INTO controles_mobile (uuid, controle, resultat, reference, lot, ticket, reception_id, import_id, carton_id, palette_cosses_id, emplacement_scanne, message, reponse, utilisateur_id)
       VALUES (UUID(), 'rangement', 'bon_emplacement', ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)`,
      [x.reference, x.lot, x.ticket, x.reception_id, k.import_id, k.id, palette.id, vers.code, `Avec le carton n° ${k.numero} : ${nomEmplacement(vers.code)} (non conforme)`, req.utilisateur.id]
    );
  }
  return reponse;
}

// ---------- Routes ----------

router.get('/zones', async (req, res, next) => {
  try {
    res.json(await produitsNonConformes(db));
  } catch (err) { next(err); }
});

router.get('/produit', async (req, res, next) => {
  try {
    const qr = String(req.query.qr ?? '').trim().slice(0, 500);
    const k = await K.cartonDuQr(db, qr);
    if (k) return res.json(await decrireCarton(db, k));
    const ticket = lireTicket(qr);
    if (!ticket && lireEmplacement(qr)) {
      return res.status(400).json({ message: "C'est l'étiquette d'un emplacement : scannez le ticket du produit (ou l'étiquette du carton). Les produits non conformes se mettent un par un, jamais toute la palette." });
    }
    if (!ticket) return res.status(400).json({ message: messageIllisible(qr) });
    res.json(await decrireColis(db, ticket));
  } catch (err) { next(err); }
});

router.post('/deplacer', M.operation([CONTROLE, 'rangement'], async (connexion, req) => {
  const qr = String(req.body.qr ?? '').trim().slice(0, 500);
  const commentaire = commentaireDe(req.body.commentaire);
  const vers = await lireLieu(connexion, req.body.vers);
  if (!vers) {
    return M.enregistrer(connexion, req, CONTROLE, 'emplacement_inconnu', {
      emplacement_scanne: String(req.body.vers ?? '').trim().slice(0, 20) || null,
      message: "Ce QR ne correspond à aucun emplacement du magasin. Rescannez l'étiquette.",
    });
  }
  const k = await K.cartonDuQr(connexion, qr, true);
  if (k) {
    if (k.inconnu) return refuser(connexion, req, { emplacement_scanne: vers.code, message: "Étiquette de carton inconnue : rescannez l'étiquette du carton" });
    if (k.statut === 'range' && k.emplacement) {
      return deplacerCarton(connexion, req, k, vers, commentaire);
    }
    return cartonDImport(connexion, req, k, qr, vers, commentaire);
  }
  const ticket = lireTicket(qr);
  if (!ticket) return M.enregistrer(connexion, req, CONTROLE, 'ticket_illisible', { message: messageIllisible(qr) });
  if (req.body.depuis === null || req.body.depuis === undefined || req.body.depuis === '') {
    return colisDImport(connexion, req, ticket, vers, commentaire);
  }
  const depuis = await lireLieu(connexion, req.body.depuis);
  if (!depuis) {
    return M.enregistrer(connexion, req, CONTROLE, 'emplacement_inconnu', {
      reference: ticket.reference, lot: ticket.lot, emplacement_scanne: String(req.body.depuis).trim().slice(0, 20),
      message: "L'emplacement de départ n'existe pas dans le magasin. Rescannez le produit.",
    });
  }
  return deplacerColis(connexion, req, ticket, depuis.code, vers, commentaire);
}));

router.get('/mes-mouvements', async (req, res, next) => {
  try {
    const [mouvements] = await db.query(
      `SELECT m.id, DATE_FORMAT(m.date_mouvement, '%Y-%m-%dT%H:%i:%s') AS date, m.reference, m.lot, m.type, m.taille_bobine,
              m.quantite, m.colis, m.depuis, m.vers, m.commentaire
       FROM mouvements_emplacement m
       WHERE m.origine = 'non_conforme' AND m.utilisateur_id = ? AND m.date_mouvement >= CURDATE()
       ORDER BY m.date_mouvement DESC, m.id DESC LIMIT 60`,
      [req.utilisateur.id]
    );
    res.json(mouvements.map((m) => ({ ...m, depuis_nom: lieu(m.depuis), vers_nom: nomEmplacement(m.vers) })));
  } catch (err) { next(err); }
});

module.exports = router;
