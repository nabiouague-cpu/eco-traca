// ==UserScript==
// @name         ORIGEN → OBC (automate de saisie des achats)
// @namespace    https://nabiouague-cpu.github.io/eco-traca/
// @version      0.4.93
// @description  Renseigne l'ERP OBC (onpointsunrise.com) à partir d'un lot copié depuis ORIGEN : compte tiers, coopérative, transporteur, producteur, connaissement brousse, données livraison, pesée, bordereau. Cherche avant de créer, remplit chaque écran et s'arrête avant « Enregistrer » pour validation.
// @author       ECORIGINE — ORIGEN
// @match        https://onpointsunrise.com/*
// @match        https://www.onpointsunrise.com/*
// @updateURL    https://nabiouague-cpu.github.io/eco-traca/automate/origen-obc-automate.user.js
// @downloadURL  https://nabiouague-cpu.github.io/eco-traca/automate/origen-obc-automate.user.js
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';
  const VERSION = '0.4.93';
  const CLE = 'origen_obc_etat';
  const ORIGEN_URL = 'https://nabiouague-cpu.github.io/eco-traca/index.html';
  const API = 'https://sfjvtwzrnzjvyhfqxswm.supabase.co/functions/v1/obc-file';   // file d'attente ORIGEN (lecture des lots, retour des résultats)
  const CLE_FILE = 'origen_obc_file';
  const CLE_CORR = 'origen_obc_correction';   // 27/11/2026 : état (localStorage) d'une correction en masse en cours, lancée depuis le bouton « 🔧 Correction » d'ORIGEN
  const ENTITE = '1';                 // ECORIGINE
  const ATTENTE_MAX = 20000;
  const NB_ETAPES = 10;
  const COMPTE_GENERAL = '401110000';   // « 401110000 - Fournisseur Exploitation » : compte général des coopératives et gros traitants (corrigé le 27/11/2026 : 401100000 - Fournisseurs était faux)
  const ETAPES = ['Compte tiers gros traitant', 'Gros traitant', 'Compte tiers coopérative', 'Coopérative', 'Transporteur', 'Producteur', 'Connaissement brousse', 'Données livraison', 'Pesée', 'Bordereau de réception'];
  const PAGES = ['/PlanComptableTiersEntite/Index', '/Fournisseur/Index', '/PlanComptableTiersEntite/Index', '/Fournisseur/Index', '/AgroParametrage/ParametrageTransporteur', '/AgroAchatProducteur/Index', '/AgroAchatConnaissementBrousse/Index', '/AgroAchatConnaissementUsine/Index', '/AgroAchatPeseeBrousse/Index', '/AgroAchatBordereauReception/Index'];
  const BTN_NOUVEAU = ['#btnCreatePlanComptableEntiteIndex', 'a[href="/Fournisseur/Create"]', '#btnCreatePlanComptableEntiteIndex', 'a[href="/Fournisseur/Create"]', 'a[href="/AgroParametrageTransporteur/Create"]', 'a[href="/AgroAchatProducteur/Create"]', 'a[href="/AgroAchatConnaissementBrousse/Create"]', 'a[href="/AgroAchatConnaissementUsine/Create"]', 'a[href="/AgroAchatPeseeBrousse/Create"]', 'a[href="/AgroAchatBordereauReception/Create"]'];
  const FORMS = ['#formCreatePlanComptableTiersEntite', '#formCreateEditFournisseur', '#formCreatePlanComptableTiersEntite', '#formCreateEditFournisseur', '#frmAgroParametrageTransporteurCreate', '#frmAgroAchatProducteurCreate', '#frmAgroAchatConnaissementBrousseCreate', '#frmAgroAchatConnaissementUsineCreate', '#frmAgroAchatPeseeBrousseCreate', '#frmAgroAchatBordereauReceptionCreate'];

  const N = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  const PLAQUE = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  // ---------- anti-veille : Chrome ralentit les onglets cachés (1 action/s, puis 1/min après 5 min) ----------
  // Les attentes passent par un Web Worker (non bridé), l'onglet garde un verrou Web Locks (ni gelé ni déchargé),
  // un son inaudible et un verrou d'écran empêchent la mise en veille ; chaque pièce est facultative et se replie sans erreur.
  const veille = (function () {
    let worker = null, seq = 0, demarre = false; const attente = new Map();
    try {
      const src = 'self.onmessage=function(e){var id=e.data.id;setTimeout(function(){self.postMessage(id)},e.data.ms)}';
      worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      worker.onmessage = (ev) => { const x = attente.get(ev.data); if (x) { attente.delete(ev.data); x.r(); } };
      worker.onerror = () => { const l = [...attente.values()]; attente.clear(); worker = null; l.forEach((x) => setTimeout(x.r, x.ms)); };
    } catch (er) { worker = null; }
    const dormir = (ms) => new Promise((r) => {
      if (!worker) return setTimeout(r, ms);
      const id = ++seq; attente.set(id, { r, ms });
      try { worker.postMessage({ id, ms }); } catch (er) { attente.delete(id); setTimeout(r, ms); }
    });
    function demarrer() {
      if (demarre) return; demarre = true;
      try { if (navigator.locks) navigator.locks.request('origen-noah-actif', () => new Promise(() => {})); } catch (er) { /* ignoré */ }
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          const ctx = new AC(), o = ctx.createOscillator(), g = ctx.createGain();
          g.gain.value = 0.0001; o.frequency.value = 30; o.connect(g); g.connect(ctx.destination); o.start();
          const reprendre = () => { try { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); } catch (er) { /* ignoré */ } };
          reprendre(); ['click', 'keydown', 'pointerdown'].forEach((ev) => window.addEventListener(ev, reprendre, { capture: true, passive: true })); setInterval(reprendre, 5000);
        }
      } catch (er) { /* ignoré */ }
      try {
        if (navigator.wakeLock) {
          const verrou = () => navigator.wakeLock.request('screen').catch(() => {});
          verrou(); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') verrou(); });
        }
      } catch (er) { /* ignoré */ }
    }
    return { dormir, demarrer };
  })();
  const dormir = veille.dormir;
  const num = (v) => { const t = String(v == null ? '' : v).trim().replace(/\s/g, '').replace(',', '.'); if (t === '') return ''; const n = Number(t); return isFinite(n) ? String(n) : ''; };
  const isoDate = (fr) => { const m = String(fr || '').match(/^(\d{2})\/(\d{2})\/(\d{4})/); return m ? m[3] + '-' + m[2] + '-' + m[1] : ''; };
  const $ = () => window.jQuery;

  // ---------- état (localStorage) ----------
  function lireEtat() {
    try {
      const e = JSON.parse(localStorage.getItem(CLE) || 'null');
      // lot lancé avec une ancienne version (7 ou 8 étapes) : on décale les étapes d'un cran
      if (e && !e.v10) { const d = e.v8 ? 2 : 3; e.v10 = true; e.etape = (e.etape || 1) + d; const f = {}; Object.keys(e.fait || {}).forEach((k) => { f[Number(k) + d] = e.fait[k]; }); e.fait = f; localStorage.setItem(CLE, JSON.stringify(e)); }
      return e;
    } catch (e) { return null; }
  }
  function ecrireEtat(e) { localStorage.setItem(CLE, JSON.stringify(e)); }
  function effacerEtat() { localStorage.removeItem(CLE); }
  // Garde-fou : une étape qui ne rend pas la main en 150 s est interrompue avec un message clair (au lieu de rester muette).
  function avecDelai(promesse, ms, lib) { let t; return Promise.race([promesse, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('Délai dépassé (' + Math.round(ms / 1000) + ' s) : « ' + lib + ' » ne répond plus. Page : ' + location.pathname + location.search)), ms); })]).finally(() => clearTimeout(t)); }
  function journal(e, texte) { e.journal = (e.journal || []).concat([new Date().toLocaleTimeString('fr-FR') + ' ' + texte]).slice(-60); ecrireEtat(e); afficherEtat(); }

  // ---------- file d'attente ORIGEN ----------
  function lireFile() { try { return JSON.parse(localStorage.getItem(CLE_FILE) || 'null') || {}; } catch (e) { return {}; } }
  function ecrireFile(f) { localStorage.setItem(CLE_FILE, JSON.stringify(f)); }
  async function api(action, data) {
    let derniere = null;
    for (let essai = 0; essai < 3; essai++) {
      try {
        const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ token: lireFile().token, action }, data || {})) });
        const j = await r.json().catch(() => ({}));
        if (r.status === 401) throw new Error('Code de liaison invalide : copie-le à nouveau depuis ORIGEN (onglet Saisie OBC › 🔑 Code de liaison)');
        if (!r.ok) throw new Error(j.erreur || 'HTTP ' + r.status);
        return j;
      } catch (err) { derniere = err; if (/Code de liaison/.test(err.message)) throw err; await dormir(2500); }
    }
    throw new Error('ORIGEN injoignable (' + (derniere && derniere.message ? derniere.message : 'réseau') + ')');
  }
  async function rapporter(achatId, statut, message, numero) {
    for (let i = 0; i < 5; i++) { try { await api('resultat', { achat_id: achatId, statut, message, bordereau_numero: numero }); return true; } catch (err) { if (/Code de liaison/.test(err.message)) break; await dormir(4000); } }
    const f = lireFile(); f.enAttenteRapport = (f.enAttenteRapport || []).concat([{ achat_id: achatId, statut, message, bordereau_numero: numero }]); ecrireFile(f); return false;
  }
  async function viderRapports() {
    const f = lireFile(); const l = f.enAttenteRapport || []; if (!l.length) return;
    f.enAttenteRapport = []; ecrireFile(f);
    for (const r of l) await rapporter(r.achat_id, r.statut, r.message, r.bordereau_numero);
  }
  const fileActive = () => !!lireFile().actif;
  const transitoire = (m) => /session OBC expirée|ne répond pas|Délai dépassé|Failed to fetch|NetworkError|HTTP 5\d\d|Connecte-toi|OBC ne reste pas sur/i.test(m || '');
  const maxEssais = (m) => (/OBC ne reste pas sur/.test(m || '') ? 4 : 30);
  // 0.4.75 : refus passagers d'OBC (HTTP 403/429, listes déroulantes qui ne se chargent pas, pesée brousse absente de la liste) à N'IMPORTE QUELLE étape (8 à 10 comprises).
  // Rien n'est enregistré avant « Enregistrer » : Noah attend de plus en plus longtemps (45 s, 90 s, 150 s) puis refait la MÊME étape, avant de compter un échec.
  // Les listes « Origine / Destination » (référentiel d'OBC à compléter à la main) sont exclues : un nouvel essai n'y changerait rien.
  const incidentOBC = (m) => /HTTP (403|429) sur|Liste non prise en compte par OBC|non reconnu dans la liste OBC(?![\s\S]*référentiel)|Le formulaire ne s'est pas ouvert|a de parcelle avec un code|fournisseur du bordereau est introuvable/i.test(m || '');   // 0.4.90 : « fournisseur du bordereau introuvable » = refus passager d'OBC (camions voisins de la même coopérative réussissent) : mêmes nouveaux essais que les autres incidents
  const passagerOBC = (m) => /HTTP (403|429|5\d\d) sur|OBC ne reste pas sur|Enregistrer.{0,3} introuvable|Liste non prise en compte par OBC|non reconnu dans la liste OBC(?![\s\S]*référentiel)|fournisseur du bordereau est introuvable|Le formulaire ne s'est pas ouvert/i.test(m || '');
  const DELAIS_INCIDENT = [45000, 90000, 150000];   // redirection d'OBC vers le menu : quelques nouveaux essais suffisent, pas 10 minutes
  async function suivantFile() {
    const f = lireFile(); if (!f.actif || f.pause) return false;
    await viderRapports();
    let r;
    try { r = await api('prochain'); }
    catch (err) { const g = lireFile(); g.erreurApi = err.message; if (/Code de liaison/.test(err.message)) g.actif = false; else dormir(20000).then(boucle); ecrireFile(g); afficherFile(); return false; }
    const g = lireFile();
    if (!r.lot) { g.actif = false; g.erreurApi = null; g.dernier = 'File terminée : ' + (g.saisis || 0) + ' saisi(s)' + ((g.rattrapes || []).length ? ', dont ' + g.rattrapes.length + ' échec(s) rattrapé(s)' : '') + ', ' + nbEchecs(g) + ' échec(s) non rattrapé(s). Les résultats sont dans ORIGEN › Saisie OBC.'; ecrireFile(g); afficherFile(); return false; }
    g.erreurApi = null; ecrireFile(g);
    // Lot « 🔧 Correction » (catalogue de problèmes connus, déposé par ORIGEN) : traitement séparé de la saisie normale d'un camion.
    if (r.lot && r.lot.type === 'correction') { demarrerCorrection(r.achat_id, r.lot); return false; }
    ecrireEtat({ v10: true, lot: r.lot, etape: Math.max(1, Math.min(NB_ETAPES, Number(r.refaire_depuis) || 1)), statut: 'a_faire', ids: {}, fait: {}, journal: [], pause: false, erreur: null, note: '', enFile: true });
    afficherEtat(); afficherFile(); return true;
  }

  // ---------- catalogue « 🔧 Correction » : problèmes connus d'OBC, ajoutés ici au fur et à mesure qu'on les résout ----------
  // ORIGEN dépose dans obc_file un lot { type:'correction', probleme:<id> } ; Noah le reconnaît ici et répare lui-même,
  // sans passer par les 10 étapes normales de saisie d'un camion. L'état (page à atteindre, compteurs) survit à une
  // navigation/rechargement d'OBC via localStorage (CLE_CORR), comme l'état d'un lot normal survit via CLE.
  function lireCorr() { try { return JSON.parse(localStorage.getItem(CLE_CORR) || 'null'); } catch (e) { return null; } }
  function ecrireCorr(c) { localStorage.setItem(CLE_CORR, JSON.stringify(c)); }
  function effacerCorr() { localStorage.removeItem(CLE_CORR); }
  // Attend la boîte de confirmation/refus qu'OBC affiche après « Enregistrer » ; renvoie le texte du refus, ou null si tout est accepté (ou si rien ne s'affiche).
  function attendreConfirmation() {
    return new Promise((resolve) => {
      let n = 0;
      const t = setInterval(() => {
        const boite = [...document.querySelectorAll('.swal2-popup, .swal-modal, .sweet-alert, .bootbox, .modal.show, .modal.in')].find((x) => x.offsetParent !== null);
        const txt = boite ? String(boite.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300) : '';
        if (txt && /introuvable|erreur|impossible|invalide|refus|échec|echec|n'existe|obligatoire|interdit|doit |non enregistr|existe d[ée]j[àa]|d[ée]j[àa] (enregistr|dans la base|utilis)/i.test(txt)) { clearInterval(t); resolve(txt); return; }
        const b = [...document.querySelectorAll('.swal2-confirm, .swal-button--confirm, .bootbox-accept, .sweet-alert .confirm')].find((x) => x.offsetParent !== null);
        if (b) { clearInterval(t); try { b.click(); } catch (er) { /* ignoré */ } resolve(null); return; }
        if (++n > 12) { clearInterval(t); resolve(null); }
      }, 400);
    });
  }
  // Chaque entrée : titre affiché dans ORIGEN, page OBC où agir, comment repérer la prochaine fiche à corriger
  // dans la page courante (trouverProchain), et comment la corriger (corriger). Ajouter une entrée ici = l'ajouter
  // au bouton « 🔧 Correction » d'ORIGEN (voir CORRECTIONS_CATALOGUE dans index.html — même id des deux côtés).
  const CORRECTIONS = {
    compte_general_401110000: {
      titre: 'Compte général fournisseur cacao (401100000 → 401110000)',
      url: '/PlanComptableTiersEntite/Index?filterEntite=' + ENTITE + '&filter=&pageSize=1000',
      // Repère, dans la page Plan comptable tiers entité actuellement affichée, la prochaine fiche Fournisseur encore sur l'ancien compte.
      trouverProchain(doc) { const l = lignesTable(doc).find((x) => x.c[2] === 'Fournisseur' && x.c[3] === '401100000'); return l ? { tr: l.tr, code: l.c[4] } : null; },
      async corriger(cible) {
        const lien = cible.tr.querySelector('a[title="Modifier"][href*="/PlanComptableTiersEntite/Edit/"]');
        if (!lien) throw new Error('lien « Modifier » introuvable pour ' + cible.code);
        lien.click();
        const form = await attendre(() => q('#frmPlanComptableTiersEntiteEdit'), 8000, 200);
        if (!form) throw new Error('formulaire d\'édition introuvable pour ' + cible.code);
        await setSelectTexte(form.querySelector('#txtplan_comptable_entite_parentAdd'), /^401110000\b/, 'Compte général', '401110000 - Fournisseur Exploitation');
        const btn = q('#btnPlanComptableEntiteEdit');
        if (!btn) throw new Error('bouton « Enregistrer » introuvable pour ' + cible.code);
        btn.click();
        const refus = await attendreConfirmation();
        if (refus) throw new Error('OBC a refusé (' + cible.code + ') : ' + refus);
        await attendre(() => !q('#frmPlanComptableTiersEntiteEdit'), 8000, 200);
        if (q('#frmPlanComptableTiersEntiteEdit')) throw new Error('le formulaire ne s\'est pas fermé après Enregistrer pour ' + cible.code);
      },
    },
  };
  async function demarrerCorrection(achatId, lot) {
    const def = CORRECTIONS[lot.probleme];
    if (!def) { await rapporter(achatId, 'echec', 'Type de correction inconnu dans Noah : ' + lot.probleme); dormir(600).then(boucle); return; }
    ecrireCorr({ achatId, probleme: lot.probleme, ok: 0, echecs: [] });
    afficherFile();
    if (!connecte()) return; // le filet de sécurité (12 s) relancera après reconnexion
    if (new RegExp('^' + def.url.split('?')[0]).test(location.pathname)) { await traiterCorrection(); return; }
    location.href = def.url;
  }
  async function traiterCorrection() {
    const corr = lireCorr(); if (!corr) return;
    const def = CORRECTIONS[corr.probleme];
    if (!def) { effacerCorr(); return; }
    for (let garde = 0; garde < 500; garde++) {
      let cible = null;
      try { cible = def.trouverProchain(document); } catch (er) { cible = null; }
      if (!cible) break;
      try { await def.corriger(cible); corr.ok++; }
      catch (er) { corr.echecs.push((cible.code || '?') + ' : ' + (er && er.message ? er.message : String(er))); }
      ecrireCorr(corr); afficherFile();
      await dormir(500);
    }
    effacerCorr();
    const msg = corr.ok + ' compte(s) corrigé(s)' + (corr.echecs.length ? ', ' + corr.echecs.length + ' échec(s) : ' + corr.echecs.slice(0, 6).join(' | ') : '');
    await rapporter(corr.achatId, (corr.ok === 0 && corr.echecs.length) ? 'echec' : 'saisi', msg);
    noterResultat(corr.echecs.length === 0, '🔧 ' + (def.titre || corr.probleme) + ' : ' + msg);
    afficherFile(); dormir(600).then(boucle);
  }
  function noterResultat(ok, texte) { const f = lireFile(); f.resultat = { ok, texte, quand: new Date().toLocaleTimeString('fr-FR') }; ecrireFile(f); }
  // Échecs non rattrapés (par connaissement) et échecs rattrapés par une reprise réussie
  function noterEchec(f, lot, texte, journal) { f.echecsLots = f.echecsLots || {}; f.echecsLots[lot.achat_id] = { num: lot.connaissement.numero, texte: String(texte || '').slice(0, 1800), journal: (journal || []).slice(-12), quand: new Date().toLocaleTimeString('fr-FR') }; f.echecs = Object.keys(f.echecsLots).length; }
  function nbEchecs(f) { return Object.keys(f.echecsLots || {}).length; }
  // 0.4.92 : la liste d'échecs est gardée dans le NAVIGATEUR et n'était jamais comparée à ORIGEN. Des camions déjà saisis depuis (à la main, ou par une autre session de Noah) ou retirés de la file
  // restaient « à reprendre » indéfiniment (16/12/2026 : 5 « échecs » dont 4 périmés, un seul réellement en échec dans ORIGEN). On ne garde donc que les échecs que la file d'ORIGEN
  // connaît encore (échec, en attente, en cours) ; les autres passent dans « rattrapés » avec la mention « plus en échec dans ORIGEN ». Sans effet si la lecture échoue ou si la liste d'ORIGEN est tronquée (20 lots).
  async function nettoyerEchecsLocaux() {
    try {
      const f0 = lireFile(); const ids = Object.keys(f0.echecsLots || {}); if (!ids.length) return 0;
      const r = await api('echecs'); const lots = (r && r.lots) || []; if (!r || !Array.isArray(r.lots) || lots.length >= 20) return 0;
      const actifs = new Set(lots.map((l) => l.achat_id));
      const g = lireFile(); let n = 0;
      ids.forEach((id) => { const a = (g.echecsLots || {})[id]; if (!a || actifs.has(id)) return;
        delete g.echecsLots[id]; if (g.relances) delete g.relances[id];
        g.rattrapes = (g.rattrapes || []).concat([{ num: a.num, texte: 'plus en échec dans ORIGEN (déjà saisi, ou retiré de la file) — ' + String(a.texte || '').slice(0, 140), quand: new Date().toLocaleTimeString('fr-FR') }]); n++; });
      if (n) { g.echecs = nbEchecs(g); ecrireFile(g); }
      return n;
    } catch (er) { return 0; }
  }
  function noterRattrape(f, lot) { const a = (f.echecsLots || {})[lot.achat_id]; if (!a) return null; delete f.echecsLots[lot.achat_id]; f.echecs = nbEchecs(f); f.rattrapes = (f.rattrapes || []).concat([{ num: a.num, texte: a.texte, quand: new Date().toLocaleTimeString('fr-FR') }]); return a; }

  // Workflow « Bordereau de réception - FNE » (créé dans OBC le 02/12/2026) : chaque bordereau enregistré crée une requête « En attente » que Nabi (Responsable Achats) doit approuver.
  // À sa demande (03/12/2026 : « Noah ne pourrait pas valider pour moi ? »), Noah approuve avec SON compte, uniquement quand la requête correspond EXACTEMENT au bordereau qu'il vient de saisir
  // (n° du bordereau ET montant brut d'ORIGEN dans le détail de la requête) et que le contrôle des montants est passé. Au moindre doute : rien n'est approuvé, la ligne le dit.
  const VALIDER_AUTO = true;
  // Requêtes « En attente » du workflow des bordereaux, lues une seule fois par passage (0.4.77 : sert aussi au rattrapage des bordereaux saisis avant la 0.4.74).
  async function requetesEnAttente() {
    const idx = await getHtml('/WorkflowSuivi/Index');
    const sel = [...idx.querySelectorAll('select')].find((x) => [...x.options].some((o) => /Bordereau de r[ée]ception/i.test(o.text)));
    const opt = sel && [...sel.options].find((o) => /Bordereau de r[ée]ception/i.test(o.text)); if (!opt) throw new Error('workflow des bordereaux introuvable dans « Suivi »');
    const liste = await getHtml('/WorkflowSuivi/Details/' + encodeURIComponent(opt.value) + '?anneeX=' + new Date().getFullYear());   // la liste des requêtes (chargée par JavaScript dans la page « Suivi »)
    const res = [];
    for (const a of [...liste.querySelectorAll('a[href*="DetailsRequete"]')]) {
      const href = a.getAttribute('href'); const det = await getHtml(href);
      const lv = [...det.querySelectorAll('a[href*="/WorkflowSuivi/Validate/"]')].find((x) => /attente/i.test(x.textContent)); if (!lv) continue;
      const vh = lv.getAttribute('href'); const vd = await getHtml(vh);
      res.push({ href, vh, vd, detail: String((vd.getElementById('txtprocess_table_row_detailsAdd2') || {}).value || '') });
    }
    return res;
  }
  // le n° doit apparaître en entier (SC120153-2026-2 ne doit pas retrouver SC120153-2026-22)
  const contientNum = (detail, num) => { const re = new RegExp('(?<![A-Za-z0-9-])' + String(num).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Za-z0-9-])'); return re.test(detail); };
  async function validerWorkflowBordereau(e, cache) {
    if (!VALIDER_AUTO) return 'validation automatique désactivée';
    const b = e.lot.bordereau || {}, num = String(b.numero || '').trim(); if (!num) return 'pas de n° de bordereau';
    const brut = Math.round((Number(e.lot.pesee && e.lot.pesee.poids_net_paye_attendu) || 0) * (Number(num_(b.pu_commodite)) || 0)); if (!(brut > 0)) return 'montant brut ORIGEN introuvable';
    const reqs = cache ? (cache.reqs = cache.reqs || await requetesEnAttente()) : await requetesEnAttente();
    for (const q of reqs) {
      const detail = q.detail;
      if (!contientNum(detail, num)) continue;
      if (!detail.replace(/[\s  ]/g, '').includes(String(brut))) return 'requête de ' + num + ' trouvée mais montant différent (' + detail.slice(-30).trim() + ' ≠ ' + brut + ') : à approuver à la main';
      const form = q.vd.getElementById('frmWorkflowSuiviValidate'); const dec = q.vd.getElementById('txtprocess_reponse_comite_decisionAdd');
      const o = dec && [...dec.options].find((x) => /^Approuv/i.test(x.text.trim())); if (!form || !o) return 'formulaire de validation illisible : à approuver à la main';
      const fd = new FormData(form); fd.set(dec.name, o.value);
      const r = await fetch(q.vh, { method: 'POST', body: fd, credentials: 'same-origin' });
      if (!r.ok) return 'OBC a refusé l\'envoi (HTTP ' + r.status + ') : à approuver à la main';
      const apres = await getHtml(q.href);
      const encore = [...apres.querySelectorAll('a[href*="/WorkflowSuivi/Validate/"]')].some((x) => /attente/i.test(x.textContent));
      if (!encore) { const i = reqs.indexOf(q); if (i >= 0) reqs.splice(i, 1); }
      return encore ? 'envoyée mais la requête reste « En attente » : à vérifier dans OBC' : 'approuvée dans le workflow';
    }
    return 'aucune requête « En attente » trouvée pour ' + num + ' (déjà approuvée ?)';
  }
  // Rattrapage (0.4.77) : approuve les requêtes encore « En attente » des camions saisis par Noah, avec les mêmes garde-fous qu'à la saisie
  // (le contrôle OBC ↔ ORIGEN doit être sans écart, et n° + montant brut de la requête doivent correspondre exactement). Au moindre doute : rien n'est approuvé.
  async function validerEnAttente(btn) {
    const lib = btn.textContent; const cache = {}; let ok = 0; const reste = [];
    try {
      btn.textContent = '⏳ Lecture des requêtes…'; cache.reqs = await requetesEnAttente();
      const total = cache.reqs.length; if (!total) { alert('Aucune requête « En attente » dans le workflow des bordereaux d\'OBC.'); return; }
      const r = await api('saisis', { max: 200 }); const lots = r.lots || [];
      for (const x of lots) {
        const num = String((x.lot && x.lot.bordereau && x.lot.bordereau.numero) || '').trim(); if (!num) continue;
        if (!cache.reqs.some((q) => contientNum(q.detail, num))) continue;
        btn.textContent = '✅ ' + x.connaissement + '…';
        let an; try { an = await controleLot(x.lot); } catch (er) { reste.push(x.connaissement + ' : lecture d\'OBC impossible'); continue; }
        if (an.length) { reste.push(x.connaissement + ' : écart avec ORIGEN, non approuvé'); continue; }
        const v = await validerWorkflowBordereau({ lot: x.lot }, cache);
        if (/^approuvée/.test(v)) ok++; else reste.push(x.connaissement + ' : ' + v);
      }
      alert('Validation terminée : ' + ok + ' bordereau(x) approuvé(s) sur ' + total + ' requête(s) en attente.\n' + (cache.reqs.length ? cache.reqs.length + ' requête(s) restent en attente (non saisies par Noah, ou hors des 200 derniers camions).' : 'Plus aucune requête en attente.') + (reste.length ? '\n\nÀ voir à la main :\n- ' + reste.join('\n- ') : ''));
    } catch (err) { alert('Validation : ' + (err && err.message || err)); } finally { btn.textContent = lib; }
  }
  const num_ = (x) => String(x == null ? '' : x).replace(/[\s  ]/g, '').replace(',', '.');
  async function finLotFile(e) {
    const f = lireFile(); const num = (e.lot.bordereau && e.lot.bordereau.numero) || '';
    let an = []; try { an = await controleLot(e.lot); } catch (er) { an = [{ maillon: 'Lecture OBC', etape: 1, champ: 'erreur', attendu: '', trouve: String(er && er.message || er).slice(0, 120) }]; }
    try { await api('controle', { achat_id: e.lot.achat_id, anomalies: an, mineurs: an.mineurs || [] }); } catch (er) { /* le contrôle sera refait */ }
    if (an.length) { const t = 'Contrôle OBC : ' + an.slice(0, 4).map((a) => a.maillon + ' › ' + a.champ + ' (attendu ' + a.attendu + ', trouvé ' + a.trouve + ')').join(' ; '); let diagC = ''; try { diagC = await avecDelai(diagnostiquer(Object.assign({}, e, { etape: 10 })), 30000, 'diagnostic OBC'); } catch (er) { diagC = 'diagnostic impossible'; } const tc = etiqueterAnomalie(e, t, diagC); await rapporter(e.lot.achat_id, 'echec', tc, ''); noterEchec(f, e.lot, tc, e.journal); ecrireFile(f); noterResultat(false, e.lot.connaissement.numero + ' : ' + t); effacerEtat(); afficherEtat(); afficherFile(); dormir(600).then(boucle); return; }
    let valid = ''; try { valid = await validerWorkflowBordereau(e); journal(e, 'Validation du workflow : ' + valid); } catch (er) { valid = 'impossible (' + (er && er.message || er) + ') : à approuver à la main'; }
    await rapporter(e.lot.achat_id, 'saisi', '', num);
    const ratt = noterRattrape(f, e.lot);
    f.saisis = (f.saisis || 0) + 1; f.consecutifs = 0; if (f.relances) delete f.relances[e.lot.achat_id]; if (f.autoRefaire) delete f.autoRefaire[e.lot.achat_id]; ecrireFile(f); noterResultat(true, e.lot.connaissement.numero + ' : saisi et contrôlé dans OBC (bordereau ' + num + '). Tous les champs concordent avec ORIGEN. Workflow : ' + valid + '.' + (ratt ? ' ⚠ La saisie avait échoué (' + ratt.texte + ') : refaite, rattrapée et validée.' : ''));
    effacerEtat(); afficherEtat(); afficherFile(); dormir(600).then(boucle);
  }
  // ---------- mémoire des anomalies (0.4.78) ----------
  // Chaque échec est reconnu d'après ce registre et étiqueté « anomalie connue » (avec l'état de sa correction) ou « NOUVELLE anomalie ».
  // On y ajoute, à chaque anomalie traitée, une ligne : ainsi Nabi voit tout de suite si un échec est un revenant (et pourquoi), et une anomalie nouvelle arrive avec son contexte (journal du camion + message affiché par OBC).
  const ANOMALIES = [
    { id: 'transporteur-liste-tronquee', motif: /sans effet après 90 s[\s\S]*Enregistrement effectué|Transporteur .*introuvable dans OBC/i, resume: 'transporteur enregistré mais non retrouvé : liste d\u2019OBC tronquée quand le nom commence par un mot courant (COOP-CA, COMPAGNIE…)', corrigee: '0.4.78 (recherche sur le mot le plus distinctif)' },
    { id: 'formulaire-non-ouvert', motif: /Le formulaire ne s'est pas ouvert/i, resume: 'formulaire OBC qui ne s\u2019ouvre pas (incident passager)', corrigee: '0.4.78 (3 nouveaux essais automatiques)' },
    { id: 'bordereau-programme-paiement', motif: /rattach[ée] à une programmation de paiement/i, resume: 'OBC refuse de supprimer le bordereau : il est rattaché à une programmation de paiement fournisseur. Noah ne peut pas le refaire tant que cette programmation existe : à supprimer par la comptabilité dans OBC, puis redemander le camion', corrigee: 'non corrigeable par Noah (refus d\u2019OBC)' },
    { id: 'parcelle-sans-code', motif: /n.a PAS gardé le code de sa parcelle|OBC efface les cases de la parcelle/i, resume: 'le code de parcelle (P001) du producteur ne s\u2019enregistre pas dans OBC', corrigee: null },
    { id: 'producteur-sans-parcelle', motif: /a de parcelle avec un code/i, resume: 'OBC ne renvoie aucune parcelle avec code pour les producteurs de la coopérative (souvent 1er camion d\u2019une coopérative)', corrigee: '0.4.89 (Noah écrit P001 lui-même par la page Modifier du producteur, puis vérifie)' },
    { id: 'net-bordereau', motif: /Bordereau › net à payer/i, resume: 'net à payer d\u2019OBC différent d\u2019ORIGEN (voir l\u2019écart par kg)', corrigee: null },
    { id: 'liste-non-prise-en-compte', motif: /Liste non prise en compte par OBC/i, resume: 'une liste déroulante d\u2019OBC (campagne, connaissement usine…) ne retient pas la valeur : regarder « OBC contient » pour voir si l\u2019élément est déjà consommé ou absent', corrigee: null },
    { id: 'pesee-non-reconnue-bordereau', motif: /Pesée brousse : .* non reconnu dans la liste OBC/i, resume: 'la pesée n\u2019est pas proposée par le formulaire du bordereau (déjà dans un bordereau, incomplète ou absente : voir « OBC contient »)', corrigee: null },
    { id: 'session-obc', motif: /HTTP (401|403) sur/i, resume: 'session OBC expirée ou refus d\u2019OBC : la file se met en pause, il faut se reconnecter à OBC puis relancer la file', corrigee: '0.4.88 (pause de la file, camion laissé à faire)' },
    { id: 'fournisseur-bordereau', motif: /fournisseur du bordereau est introuvable/i, resume: 'OBC ne retrouve pas le fournisseur à partir de la pesée', corrigee: '0.4.90 (nouveaux essais 45 s / 90 s / 150 s avant de compter un échec) ; 0.4.92 (relances remises à zéro à chaque lancement, attente plus longue après le choix de la pesée aux reprises) ; 0.4.93 (Noah ferme la fenêtre d\'erreur et refait seul le camion à partir des données livraison, une fois)' }
  ];
  // 0.4.80 : à chaque échec, Noah va LUI-MÊME regarder dans OBC (lecture seule) où en est le camion et l'écrit dans le message d'échec :
  // brousse / livraison / pesée / bordereau présents ou absents (avec leur ligne), listes ouvertes du formulaire (nombre d'options, campagne choisie).
  // Ainsi une anomalie arrive avec ce qu'OBC contient vraiment, sans qu'il faille ouvrir OBC pour comprendre (ex. « pesée non reconnue dans la liste » : est-elle déjà dans un bordereau ? absente ? incomplète ?).
  // 0.4.81 : cas « aucun producteur avec parcelle codée » : on lit la liste des producteurs d'OBC pour cette coopérative et la fiche des 2 premiers (champs « parcelle » / « commodité »),
  // pour voir si leurs parcelles existent sans code, sont d'une autre commodité ou n'existent pas. Lecture seule.
  async function diagProducteurs(e) {
    const out = []; const idF = e && e.ids && e.ids.fournisseur_id; if (!idF) return 'fournisseur OBC inconnu';
    let liste = []; try { liste = await getJson('/AppMethods1/LoadAgroProducteursByFournisseurId2?FournisseurId=' + idF); } catch (er) { return 'liste des producteurs illisible'; }
    const prods = (liste || []).filter((p) => jsonVal(p) !== '' && jsonTxt(p) !== '');
    out.push(prods.length + ' producteur(s) dans OBC pour cette coopérative (fournisseur ' + idF + ') : ' + prods.slice(0, 5).map((p) => jsonVal(p) + '=' + jsonTxt(p)).join(', '));
    for (const p of prods.slice(0, 2)) {
      let doc = null, err = '';
      for (const u of ['/AgroAchatProducteur/Edit/' + encodeURIComponent(jsonVal(p)), '/AgroAchatProducteur/Edit?id=' + encodeURIComponent(jsonVal(p))]) { try { doc = await getHtml(u); if (doc && doc.querySelector('input,select')) break; } catch (er) { err = String(er && er.message || er).slice(0, 50); doc = null; } }
      if (!doc) { out.push('fiche producteur ' + jsonVal(p) + ' illisible' + (err ? ' (' + err + ')' : '')); continue; }
      const champs = [...doc.querySelectorAll('input,select')].filter((x) => /parcelle|commodite/i.test(x.id || x.name || '')).map((x) => { const v = x.tagName === 'SELECT' ? ((x.options[x.selectedIndex] || {}).text || '') : x.value; return String(x.id || x.name).replace(/^txt/, '') + '=' + String(v || '').trim().slice(0, 25); });
      out.push('fiche producteur ' + jsonVal(p) + ' : ' + (champs.length ? champs.slice(0, 14).join(', ') : 'aucun champ parcelle lu (page « ' + String(doc.title || '?').slice(0, 30) + ' »)'));
    }
    return out.join(' ; ');
  }
  async function diagnostiquer(e, msg) {
    const d = [];
    const resume = (r) => !r ? 'absente' : r.illisible ? 'présente mais OBC plante en l\u2019affichant' : 'présente [' + (r.c || []).map((x) => String(x || '').trim().replace(/\s+/g, ' ')).filter(Boolean).slice(0, 16).join(' | ').slice(0, 230) + ']';
    const sur = async (lib, f) => { try { d.push(lib + ' ' + resume(await f())); } catch (er) { d.push(lib + ' illisible (' + String(er && er.message || er).slice(0, 60) + ')'); } };
    if (e && e.lot && e.etape >= 7) {
      await sur('brousse', () => existeBrousse(e)); await sur('livraison', () => existeUsine(e)); await sur('pesée', () => existePesee(e)); await sur('bordereau', () => existeBordereau(e));
    }
    try {
      const lib = (el) => { if (!el) return ''; const o = el.options && el.options[el.selectedIndex]; return o ? String(o.text || '').trim().slice(0, 40) : ''; };
      const lst = (id, nom) => { const el = q(id); if (el && el.options) d.push('liste ' + nom + ' : ' + (el.options.length - 1) + ' choix' + (lib(el) ? ', choisi « ' + lib(el) + ' »' : ', rien de choisi')); };
      { const cp = q('#txtproducteur_parcelle_codeAdd0'); if (cp) d.push('formulaire producteur : code parcelle « ' + cp.value + ' », superficie « ' + ((q('#txtparcelle_superficie_totaleAdd0') || {}).value || '') + ' », potentiel « ' + ((q('#txtparcelle_production_potentielleAdd0') || {}).value || '') + ' », commodité « ' + lib(q('#txtcommodite_idAdd0')) + ' »'); }
      lst('#txtcampagne_idAdd', 'campagne'); lst('#txtpesee_brousse_idAdd', 'pesées'); lst('#txtconnaissement_usine_idAdd', 'connaissements usine'); lst('#txtproducteur_parcelle_idAdd0', 'parcelles');
      const code = e && e.lot && e.lot.pesee && e.lot.pesee.code; const sp = q('#txtpesee_brousse_idAdd');
      if (sp && code) d.push('pesée ' + code + (Array.from(sp.options).some((o) => String(o.text).includes(code)) ? ' PRÉSENTE' : ' ABSENTE') + ' dans la liste du formulaire');
    } catch (er) { /* facultatif */ }
    if (/a de parcelle avec un code/i.test(String(msg || ''))) { try { d.push(await diagProducteurs(e)); } catch (er) { d.push('producteurs illisibles'); } }
    return d.join(' ; ');
  }
  function etiqueterAnomalie(e, texte, diag) {
    const a = ANOMALIES.find((x) => x.motif.test(String(texte || '')));
    const marque = a ? ' ‹anomalie connue « ' + a.id + ' » : ' + a.resume + ' — ' + (a.corrigee ? (/^non /.test(a.corrigee) ? a.corrigee : 'corrigée dans Noah ' + a.corrigee) : 'pas encore corrigée') + '›' : ' ‹NOUVELLE anomalie, inconnue de Noah›';
    let vis = ''; try { const v = erreurVisible(); if (v && String(texte).indexOf(v.slice(0, 40)) < 0) vis = ' | Écran OBC : ' + v; } catch (er) { /* facultatif */ }
    let ctx = ''; try { const j = ((e && e.journal) || []).slice(-3).join(' // '); if (j) ctx = ' | Journal : ' + j; } catch (er) { /* facultatif */ }
    return (String(texte) + marque + (diag ? ' | OBC contient : ' + diag : '') + vis + ctx).slice(0, 1800);
  }
  async function echecLot(e, msg) {
    fermerFenetresOBC();   // 0.4.93 : plus de fenêtre d'erreur laissée ouverte sur la page
    const f = lireFile(); const texte = ETAPES[e.etape - 1] + ' : ' + msg;
    // 0.4.93 : « fournisseur du bordereau introuvable » = OBC n'a pas de fournisseur sur les données livraison / la pesée de CE camion (constaté deux fois sur SC081885-2026-2-51 : refaire le même formulaire ne change rien).
    // Noah refait lui-même ce camion à partir des données livraison (UNE seule fois par camion), comme le conseil affiché dans son panneau. Garde-fous : jamais si un bordereau existe déjà dans OBC ; ce camion seul ; chaque suppression est relue.
    if (/fournisseur du bordereau est introuvable/i.test(msg) && e.lot && !((f.autoRefaire || {})[e.lot.achat_id])) {
      f.autoRefaire = f.autoRefaire || {}; f.autoRefaire[e.lot.achat_id] = Date.now(); ecrireFile(f);
      journal(e, 'Fournisseur du bordereau introuvable : Noah refait ce camion seul à partir des données livraison (suppression dans OBC de la pesée et des données livraison de ce camion, puis ressaisie avec ORIGEN)'); ecrireEtat(e);
      if (await refaireDepuis(8, true)) return;
      const e5 = lireEtat() || e; journal(e5, 'Reprise automatique impossible : le camion suit le circuit normal des échecs'); ecrireEtat(e5);
    }
    // Incident passager d'OBC (redirection vers le menu, formulaire disparu) avant la pesée : rien de risqué n'est enregistré ;
    // Noah remet lui-même le lot en file (3 fois au plus) après une pause, sans le compter comme échec.
    // 0.4.91 : valable à TOUTES les étapes (chaque étape recontrôle ce qui est déjà dans OBC avant d'écrire, donc une reprise ne crée jamais de doublon) et pour tous les refus passagers
    // (listes qui ne retiennent pas la valeur, pesée absente de la liste, fournisseur introuvable…). Délais croissants : 30 s, 2 min, 5 min. Un camion n'est compté en échec qu'après ces 3 reprises + les 3 nouveaux essais sur place.
    if (passagerOBC(msg)) {
      f.relances = f.relances || {}; const n = (f.relances[e.lot.achat_id] || 0) + 1; f.relances[e.lot.achat_id] = n;
      if (n <= 3) {
        ecrireFile(f); const dly = [30000, 120000, 300000][n - 1];
        if (await rapporter(e.lot.achat_id, 'attente', 'Incident passager OBC, nouvel essai automatique (' + n + '/3) : ' + texte, '')) {
          journal(e, 'Incident passager OBC : lot remis en file automatiquement (' + n + '/3), reprise dans ' + Math.round(dly / 1000) + ' s');
          effacerEtat(); afficherEtat(); afficherFile(); dormir(dly).then(boucle); return;
        }
      }
    }
    // 0.4.88 : session OBC expirée (HTTP 401/403 qui persiste après les nouveaux essais). Ce n'est la faute d'aucun camion : Noah met la FILE en pause (sans compter d'échec,
    // sans enchaîner les camions suivants qui échoueraient pareil) et attend que Nabi se reconnecte à OBC puis relance la file. Le camion reste « à faire ».
    if (/HTTP (401|403) sur/.test(msg)) {
      const f2 = lireFile(); f2.pause = true; f2.pauseSession = true; f2.pauseLe = Date.now(); f2.dernier = 'SESSION OBC EXPIRÉE : reconnecte-toi dans OBC, puis clique « Lancer la file ». Le camion ' + e.lot.connaissement.numero + ' reste à faire (pas compté comme échec).';
      ecrireFile(f2);
      await rapporter(e.lot.achat_id, 'attente', 'Session OBC expirée (HTTP 401/403) : file en pause, camion à reprendre après reconnexion. ' + texte, '');
      journal(e, 'Session OBC expirée : file mise en pause, camion laissé à faire'); effacerEtat(); afficherEtat(); afficherFile(); return;
    }
    let diag = ''; try { diag = await avecDelai(diagnostiquer(e, msg), 45000, 'diagnostic OBC'); } catch (er) { diag = 'diagnostic impossible (' + String(er && er.message || er).slice(0, 80) + ')'; }
    const complet = etiqueterAnomalie(e, texte, diag);
    await rapporter(e.lot.achat_id, 'echec', complet, '');
    noterEchec(f, e.lot, complet, e.journal); f.consecutifs = (f.consecutifs || 0) + 1;
    if (f.consecutifs >= 3) { f.actif = false; f.dernier = 'File arrêtée : 3 échecs de suite. Dernier : ' + texte; }
    ecrireFile(f); noterResultat(false, e.lot.connaissement.numero + ' : ÉCHEC — ' + texte); effacerEtat(); afficherEtat(); afficherFile(); dormir(600).then(boucle);
  }
  // Bouton « Enregistrer » du formulaire de l'étape k (dans la fenêtre modale qui le contient).
  function boutonEnregistrer(k) {
    const f = q(FORMS[k - 1]); const zone = (f && f.closest('.modal')) || document;
    const cand = [...zone.querySelectorAll('button, input[type=submit], input[type=button], a.btn')].filter((b) => b.offsetParent !== null && /enregistrer/i.test(b.textContent || b.value || ''));
    return cand.find((b) => /btn(Create|Save|Add)/i.test(b.id)) || cand[0] || null;
  }
  // Dit QUELLES cases du formulaire de l'étape k bloquent « Enregistrer » : requises et vides, marquées invalides, ou en lecture seule vides.
  function champsBloquants(k) {
    const f = q(FORMS[k - 1]); if (!f) return '';
    const nomDe = (el) => String(el.id || el.name || '?').replace(/^(txt|lbl)/, '').replace(/Add$/, '');
    const vides = [], invalides = [], lecture = [];
    f.querySelectorAll('input, select, textarea').forEach((el) => {
      if (['submit', 'button', 'checkbox', 'radio'].includes(el.type)) return;
      const vide = !String(el.value || '').trim();
      const requis = el.required || el.hasAttribute('data-val-required') || el.getAttribute('aria-required') === 'true';
      const inv = el.getAttribute('aria-invalid') === 'true' || /input-validation-error|is-invalid|has-error|error/.test(el.className || '');
      if (el.type === 'hidden') { if (vide && requis) vides.push(nomDe(el) + ' (caché)'); return; }
      if (inv) invalides.push(nomDe(el) + (vide ? ' (vide)' : ' = ' + String(el.value).slice(0, 20)));
      else if (vide && requis) vides.push(nomDe(el));
      else if (vide && (el.readOnly || el.disabled)) lecture.push(nomDe(el));
    });
    // 0.4.68 : validité native (type/pas/motif/min/max) et erreurs du validateur jQuery : ce que les contrôles ci-dessus ne voient pas
    const natifs = []; try { f.querySelectorAll('input, select, textarea').forEach((el) => { if (el.type !== 'hidden' && el.willValidate && !el.validity.valid) natifs.push(nomDe(el) + ' = « ' + String(el.value).slice(0, 18) + ' » (' + (el.validationMessage || 'invalide').slice(0, 50) + ')'); }); } catch (er) { /* ignoré */ }
    const jqErr = []; try { const jq = window.jQuery || window.$; const v = jq && jq(f).data('validator'); if (v && v.errorList) v.errorList.forEach((x) => jqErr.push(nomDe(x.element) + ' : ' + String(x.message).slice(0, 50))); } catch (er) { /* ignoré */ }
    return [vides.length ? 'Requis et vides : ' + vides.join(', ') : '', invalides.length ? 'Invalides : ' + invalides.join(', ') : '', lecture.length ? 'Verrouillés vides : ' + lecture.join(', ') : '', natifs.length ? 'Refusés par le navigateur : ' + natifs.join(' ; ') : '', jqErr.length ? 'Validateur OBC : ' + jqErr.join(' ; ') : ''].filter(Boolean).join(' ; ');
  }
  // Relevé des cases d'un formulaire (nom = valeur, [lecture seule / verrouillé / requis]) : pour comprendre pourquoi OBC garde « Enregistrer » inactif.
  function releveForm(k) {
    const f = q(FORMS[k - 1]); if (!f) return 'formulaire absent';
    const nomDe = (el) => String(el.id || el.name || '?').replace(/^(txt|lbl)/, '').replace(/Add$/, '');
    const l = []; f.querySelectorAll('input, select, textarea').forEach((el) => { if (['submit', 'button', 'checkbox', 'radio'].includes(el.type)) return; const fl = (el.readOnly ? 'L' : '') + (el.disabled ? 'D' : '') + (el.required || el.hasAttribute('data-val-required') ? 'R' : ''); const v = el.tagName === 'SELECT' ? ((el.options[el.selectedIndex] || {}).text || '') : el.value; l.push(nomDe(el) + '=' + String(v).replace(/\s+/g, ' ').slice(0, 22) + (fl ? '[' + fl + ']' : '')); });
    return l.join(' | ');
  }
  function erreurVisible() { return [...document.querySelectorAll('.toast-error .toast-message, .toast-error, .alert-danger, .swal2-html-container, .field-validation-error, .validation-summary-errors, .text-danger, .has-error .help-block, .invalid-feedback, .toast-warning, .toast-info')].filter((x) => x.offsetParent !== null).map((x) => x.textContent.trim()).filter(Boolean).slice(0, 2).join(' | ').slice(0, 220); }
  // Si OBC demande une confirmation après « Enregistrer » (boîte SweetAlert / Bootbox), on l'accepte.
  // 0.4.93 : ferme la fenêtre d'OBC (SweetAlert, Bootbox, modale) en cliquant sur son bouton OK. À n'appeler qu'APRÈS avoir lu et gardé son texte.
  function fermerFenetresOBC() {
    try {
      const vis = (x) => x && x.offsetParent !== null;
      let n = 0;
      [...document.querySelectorAll('.swal2-confirm, .swal-button--confirm, .bootbox-accept, .sweet-alert .confirm')].filter(vis).forEach((b) => { try { b.click(); n++; } catch (_) { /* ignoré */ } });
      if (!n) { const boite = [...document.querySelectorAll('.swal2-popup, .swal-modal, .sweet-alert, .bootbox, .modal.show, .modal.in')].find(vis);
        const ok = boite && [...boite.querySelectorAll('button, input[type=button], a.btn')].filter(vis).find((b) => /^\s*(ok|fermer|oui)\s*$/i.test(b.textContent || b.value || ''));
        if (ok) { ok.click(); n++; } }
      return n;
    } catch (_) { return 0; }
  }
  function confirmerBoite() {
    let n = 0;
    const t = setInterval(() => {
      // Fenêtre OBC visible (SweetAlert, Bootbox, modale) : si c'est un message de REFUS, on le lit, on le garde et on NE le ferme PAS (avant, Noah la fermait avant qu'on puisse la lire) ; sinon c'est une demande de confirmation : on l'accepte.
      const boite = [...document.querySelectorAll('.swal2-popup, .swal-modal, .sweet-alert, .bootbox, .modal.show, .modal.in')].find((x) => x.offsetParent !== null);
      const txt = boite ? String(boite.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300) : '';
      if (txt && /introuvable|erreur|impossible|invalide|refus|échec|echec|n'existe|obligatoire|interdit|doit |non enregistr|existe d[ée]j[àa]|d[ée]j[àa] (enregistr|dans la base|utilis)/i.test(txt)) {
        clearInterval(t); const ee = lireEtat(); if (ee) { ee.erreurBoite = txt; journal(ee, 'Fenêtre OBC : ' + txt); ecrireEtat(ee); }
        setTimeout(() => { if (fermerFenetresOBC()) { const e3 = lireEtat(); if (e3) { journal(e3, 'Fenêtre d\'erreur fermée (OK) par Noah'); ecrireEtat(e3); } } }, 500);   // 0.4.93 : le texte est gardé, on ferme la fenêtre pour ne pas bloquer la page
        return;
      }
      const b = [...document.querySelectorAll('.swal2-confirm, .swal-button--confirm, .bootbox-accept, .sweet-alert .confirm')].find((x) => x.offsetParent !== null);
      if (b) { clearInterval(t); try { b.click(); } catch (er) { /* ignoré */ } }
      if (++n > 12) clearInterval(t);
    }, 400);
  }
  async function enregistrerAuto(e) {
    if (/⚠/.test(e.note || '')) { await echecLot(e, 'contrôle non concordant, rien n\'a été enregistré. ' + e.note); return false; }
    const b = await attendre(() => boutonEnregistrer(e.etape), 8000, 300);
    if (!b) {
      // formulaire disparu avant d'enregistrer (OBC a rechargé ou redirigé la page) : rien n'a été enregistré, on rouvre le formulaire (2 essais)
      if ((e.reEnreg || 0) < 2) { e.reEnreg = (e.reEnreg || 0) + 1; e.statut = 'a_faire'; ecrireEtat(e); journal(e, ETAPES[e.etape - 1] + ' : formulaire disparu avant « Enregistrer », nouvel essai (' + e.reEnreg + '/2)'); dormir(3000).then(boucle); return false; }
      await echecLot(e, 'bouton « Enregistrer » introuvable'); return false;
    }
    await attendre(() => !b.disabled, 6000, 300);
    if (b.disabled) {
      // 0.4.67 : on relance les contrôles d'OBC (keyup/blur sur chaque case, validation jQuery) puis on attend encore avant de déclarer l'échec
      try { const fo = q(FORMS[e.etape - 1]); if (fo) { fo.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea').forEach((el) => { ['keyup', 'input', 'change', 'blur', 'focusout'].forEach((ev) => el.dispatchEvent(new Event(ev, { bubbles: true }))); }); const jq = window.jQuery || window.$; if (jq && jq.fn && jq.fn.valid) { try { jq(fo).valid(); } catch (er) { /* ignoré */ } } } } catch (er) { /* ignoré */ }
      await attendre(() => !b.disabled, 4000, 300);
    }
    if (b.disabled) { const cb = champsBloquants(e.etape); journal(e, ETAPES[e.etape - 1] + ' : « Enregistrer » inactif. ' + (cb || 'Aucun champ requis vide repéré')); try { journal(e, 'Relevé du formulaire (L = lecture seule, D = verrouillé, R = requis) : ' + releveForm(e.etape)); } catch (er) { /* ignoré */ } await echecLot(e, 'bouton « Enregistrer » inactif (champ obligatoire non rempli). ' + (cb ? cb + '. ' : '') + erreurVisible()); return false; }
    e.t_save = Date.now(); e.cliques = (e.cliques || 0) + 1; ecrireEtat(e);
    journal(e, ETAPES[e.etape - 1] + ' : enregistrement automatique');
    b.click(); confirmerBoite(); return true;
  }

  // ---------- panneau ----------
  let panneau, zoneTexte, zoneEtat;
  function creerPanneau() {
    if (document.getElementById('origen-obc')) return;
    panneau = document.createElement('div');
    panneau.id = 'origen-obc';
    panneau.style.cssText = 'position:fixed;top:60px;right:12px;z-index:2147483647;width:360px;max-height:calc(100vh - 80px);overflow-y:auto;overflow-x:hidden;background:#fff;border:1px solid #cfd8d4;border-radius:12px;box-shadow:0 10px 30px rgba(14,59,54,.18);font:13px/1.45 Arial,Helvetica,sans-serif;color:#1e2b29;';
    panneau.innerHTML = '<div style="background:#0E3B36;color:#fff;padding:10px 14px;border-radius:12px 12px 0 0;font-weight:700;display:flex;justify-content:space-between;align-items:center;cursor:move;" id="oo-tete"><span>🤖 Noah · ORIGEN → OBC <small style="font-weight:400;opacity:.75">v' + VERSION + '</small></span><span id="oo-ferme" style="cursor:pointer;opacity:.8;">✕</span></div>'
      + '<div style="padding:12px 14px;">'
      + '<div id="oo-etat" style="margin-bottom:10px;white-space:pre-wrap;max-height:260px;overflow:auto;"></div>'
      + '<div id="oo-version" style="display:none;background:#fdecea;border:1px solid #B3261E;border-radius:8px;padding:6px 8px;margin-bottom:8px;font-size:12px;"></div>'
      + '<div id="oo-file" style="border:1px solid #cfd8d4;border-radius:8px;padding:8px;margin-bottom:8px;background:#f6faf8;">'
      + '<div style="font-weight:700;">🤖 File ORIGEN <span id="oo-file-etat" style="font-weight:400;color:#5b6b68;"></span></div>'
      + '<input id="oo-token" placeholder="Code de liaison (ORIGEN › Saisie OBC › 🔑) — une seule fois" style="width:100%;box-sizing:border-box;border:1px solid #cfd8d4;border-radius:6px;padding:5px;margin:6px 0;font:12px monospace;">'
      + '<label style="display:flex;gap:6px;align-items:center;margin-bottom:6px;"><input type="checkbox" id="oo-auto" checked> Enregistrer automatiquement</label>'
      + '<button id="oo-file-go" style="background:#0E3B36;color:#fff;border:0;border-radius:8px;padding:8px 12px;font-weight:700;cursor:pointer;">▶ Lancer la file</button> '
      + '<button id="oo-file-stop" style="background:#fff;border:1px solid #cfd8d4;border-radius:8px;padding:8px 12px;cursor:pointer;">⏹ Arrêter la file</button></div>'
      + '<textarea id="oo-lot" placeholder="Colle ici le lot copié depuis ORIGEN (bouton « Saisir dans OBC »)" style="width:100%;box-sizing:border-box;height:60px;border:1px solid #cfd8d4;border-radius:8px;padding:6px;font:12px monospace;"></textarea>'
      + '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">'
      + '<button id="oo-demarrer" style="background:#F2B705;border:0;border-radius:8px;padding:8px 12px;font-weight:700;cursor:pointer;">Démarrer</button>'
      + '<button id="oo-continuer" style="background:#fff;border:1px solid #cfd8d4;border-radius:8px;padding:7px 10px;cursor:pointer;">Continuer</button>'
      + '<button id="oo-pause" style="background:#fff;border:1px solid #cfd8d4;border-radius:8px;padding:7px 10px;cursor:pointer;">Pause</button>'
      + '<button id="oo-journal" style="background:#fff;border:1px solid #cfd8d4;border-radius:8px;padding:7px 10px;cursor:pointer;">Copier le journal</button>'
      + '<button id="oo-enqueter" title="Lecture seule : relit dans OBC tout ce qui concerne un camion (lignes, boutons, page Corriger) et copie le résultat" style="background:#fff;border:1px solid #0E3B36;color:#0E3B36;border-radius:8px;padding:7px 10px;cursor:pointer;">🔎 Enquêter</button>'
      + '<button id="oo-echecs-copier" title="Copie tous les échecs avec le message d\'OBC et le journal de chaque camion" style="background:#fff;border:1px solid #B3261E;color:#B3261E;border-radius:8px;padding:7px 10px;cursor:pointer;">📋 Copier les échecs</button>'
      + '</div>'
      + '<div id="oo-conseil" style="display:none;margin-top:8px;background:#fff6d6;border:1px solid #e0a030;border-radius:8px;padding:6px 8px;font-size:12px;"></div>'
      + '<div style="margin-top:10px;border:1px solid #f0c9c6;border-radius:10px;background:#fff8f7;padding:8px;">'
      + '<div style="font-weight:700;color:#B3261E;margin-bottom:6px;">↩ Refaire à partir de…</div>'
      + '<div style="display:flex;gap:6px;flex-wrap:wrap;">'
      + '<button id="oo-refaire7" title="Supprime dans OBC, pour CE camion, le bordereau, la pesée, les données livraison et le connaissement brousse, puis refait toute la saisie depuis l\'étape 1 avec ORIGEN" style="background:#B3261E;border:1px solid #B3261E;border-radius:8px;padding:7px 10px;cursor:pointer;color:#fff;font-weight:700;">↻ Tout depuis le début</button>'
      + '<button id="oo-refaire8" title="Supprime dans OBC le bordereau, la pesée puis les données livraison de ce camion, et les refait avec ORIGEN" style="background:#fff;border:1px solid #B3261E;border-radius:8px;padding:7px 10px;cursor:pointer;color:#B3261E;">1 · Données livraison</button>'
      + '<button id="oo-refaire9" title="Supprime dans OBC le bordereau puis la pesée de ce camion, et les refait avec ORIGEN" style="background:#fff;border:1px solid #B3261E;border-radius:8px;padding:7px 10px;cursor:pointer;color:#B3261E;">2 · Pesée</button>'
      + '<button id="oo-refaire10" title="Supprime dans OBC le bordereau de ce camion et le refait avec ORIGEN" style="background:#fff;border:1px solid #B3261E;border-radius:8px;padding:7px 10px;cursor:pointer;color:#B3261E;">3 · Bordereau</button>'
      + '</div><div style="font-size:11px;color:#5b6b68;margin-top:5px;">Ne supprime que ce qui vient après le point choisi, après confirmation. Les étapes avant restent intactes.</div></div>'
      + '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;">'
      + '<button id="oo-recolte" title="Repère les pesées enregistrées sans récolte et la renseigne (modification, pas de suppression)" style="background:#fff;border:1px solid #cfd8d4;border-radius:8px;padding:7px 10px;cursor:pointer;">🌾 Contrôler la récolte</button>'
      + '<button id="oo-controle" title="Relit dans OBC les connaissements déjà saisis et compare à ORIGEN (poids, récolte, montants)" style="background:#fff;border:1px solid #cfd8d4;border-radius:8px;padding:7px 10px;cursor:pointer;">🔎 Contrôler les saisis</button>'
      + '<button id="oo-valider" title="Approuve à ta place les bordereaux encore « En attente » dans le workflow, seulement si le n° et le montant correspondent exactement à ORIGEN" style="background:#fff;border:1px solid #cfd8d4;border-radius:8px;padding:7px 10px;cursor:pointer;">✅ Valider les en attente</button>'
      + '<button id="oo-stop" style="background:#fff;border:1px solid #cfd8d4;border-radius:8px;padding:7px 10px;cursor:pointer;color:#B3261E;">Effacer le lot</button>'
      + '</div></div>';
    document.body.appendChild(panneau);
    zoneTexte = panneau.querySelector('#oo-lot'); zoneEtat = panneau.querySelector('#oo-etat');
    // Onglet « ORIGEN » toujours visible : « × » réduit seulement le panneau, un clic sur l'onglet le rouvre (un double-clic le remet à sa place d'origine).
    const onglet = document.createElement('div');
    onglet.id = 'origen-obc-onglet'; onglet.textContent = '🤖 Noah'; onglet.title = 'Ouvrir l\'automate (double-clic : remettre à sa place)';
    onglet.style.cssText = 'position:fixed;right:0;bottom:120px;z-index:2147483646;background:#0E3B36;color:#fff;padding:8px 12px;border-radius:10px 0 0 10px;font:700 12px Arial,Helvetica,sans-serif;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.25);display:none;';
    document.body.appendChild(onglet);
    const ranger = () => { panneau.style.display = 'none'; onglet.style.display = 'block'; };
    const rouvrir = () => { panneau.style.display = ''; onglet.style.display = 'none'; const r = panneau.getBoundingClientRect(); if (r.right < 80 || r.left > innerWidth - 80 || r.top < 0 || r.top > innerHeight - 40) { panneau.style.left = 'auto'; panneau.style.right = '12px'; panneau.style.top = '60px'; } };
    onglet.onclick = rouvrir;
    onglet.ondblclick = () => { rouvrir(); panneau.style.left = 'auto'; panneau.style.right = '12px'; panneau.style.top = '60px'; };
    panneau.querySelector('#oo-ferme').onclick = ranger;
    panneau.querySelector('#oo-demarrer').onclick = demarrer;
    panneau.querySelector('#oo-file-go').onclick = async () => {
      const f = lireFile(); const t = panneau.querySelector('#oo-token').value.trim(); if (t) f.token = t;
      if (!f.token) { alert('Colle d\'abord le code de liaison (ORIGEN › Saisie OBC › 🔑 Code de liaison).'); return; }
      f.auto = panneau.querySelector('#oo-auto').checked; f.actif = true; f.pause = false; f.pauseSession = false; f.reprisesAuto = 0; f.saisis = 0; f.rattrapes = []; f.relances = {}; f.echecs = nbEchecs(f); f.consecutifs = 0; f.dernier = ''; f.erreurApi = null; ecrireFile(f);   // 0.4.92 : relances remises à zéro (un camion qui avait épuisé ses 3 reprises échouait aussitôt à chaque nouveau lancement)
      try { await api('liberer'); } catch (err) { f.actif = false; f.erreurApi = err.message; ecrireFile(f); afficherFile(); return; }
      await nettoyerEchecsLocaux();
      // « Lancer la file » = repartir de zéro : ORIGEN vient de libérer les lots en cours, donc tout état local resté d'un lot ou d'une correction précédente (planté, en pause, en erreur) est périmé et empêchait la file de démarrer (03/12/2026 : un seul appel au serveur, jamais de « prochain »).
      effacerEtat(); effacerCorr(); enCours = false;
      afficherEtat(); afficherFile(); boucle();
    };
    panneau.querySelector('#oo-file-stop').onclick = () => { const f = lireFile(); f.actif = false; ecrireFile(f); afficherFile(); };
    panneau.querySelector('#oo-auto').onchange = (ev) => { const f = lireFile(); f.auto = ev.target.checked; ecrireFile(f); };
    panneau.querySelector('#oo-continuer').onclick = () => { const e = lireEtat(); if (!e) return; e.pause = false; e.erreur = null; if (e.statut === 'attente_enregistrement') e.statut = 'verifier'; ecrireEtat(e); boucle(); };
    panneau.querySelector('#oo-pause').onclick = () => { const e = lireEtat(); if (!e) return; e.pause = !e.pause; ecrireEtat(e); afficherEtat(); if (!e.pause) boucle(); };
    panneau.querySelector('#oo-echecs-copier').onclick = async () => {
      await nettoyerEchecsLocaux();
      const f = lireFile(), e = lireEtat(), L = [];
      L.push('Noah v' + VERSION + ' — échecs au ' + new Date().toLocaleString('fr-FR') + ' — page ' + location.pathname);
      L.push(nbEchecs(f) + ' échec(s) à reprendre, ' + (f.saisis || 0) + ' saisi(s), ' + (f.rattrapes || []).length + ' rattrapé(s)');
      Object.values(f.echecsLots || {}).forEach((x, i) => { L.push('', (i + 1) + ') ' + x.num + ' (à ' + x.quand + ') : ' + x.texte); (x.journal || []).forEach((j) => L.push('     ' + j)); });
      if ((f.rattrapes || []).length) { L.push('', 'Rattrapés :'); f.rattrapes.forEach((x) => L.push(' - ' + x.num + ' : ' + x.texte)); }
      if (e) { L.push('', 'Camion en cours : ' + (e.lot && e.lot.connaissement && e.lot.connaissement.numero) + ', étape ' + e.etape + ' (' + e.statut + ')' + (e.erreur ? ', erreur : ' + e.erreur : '')); (e.journal || []).slice(-15).forEach((j) => L.push('     ' + j)); }
      const t = L.join('\n'); let ok = false;
      try { await navigator.clipboard.writeText(t); ok = true; } catch (er) { try { const ta = document.createElement('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;left:-9999px'; document.body.appendChild(ta); ta.select(); ok = document.execCommand('copy'); ta.remove(); } catch (er2) { ok = false; } }
      const b = panneau.querySelector('#oo-echecs-copier'); const avant = b.textContent; b.textContent = ok ? '✓ Copié (' + nbEchecs(f) + ')' : '✗ Copie impossible'; setTimeout(() => { b.textContent = avant; }, 2500);
    };
    panneau.querySelector('#oo-enqueter').onclick = async () => {
      const b = panneau.querySelector('#oo-enqueter'); const avant = b.textContent; b.textContent = '… lecture d\'OBC'; b.disabled = true;
      let t; try { t = await enqueter(); } catch (er) { t = 'Enquête impossible : ' + (er && er.message || er); }
      let ok = false; try { await navigator.clipboard.writeText(t); ok = true; } catch (er) { try { const ta = document.createElement('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;left:-9999px'; document.body.appendChild(ta); ta.select(); ok = document.execCommand('copy'); ta.remove(); } catch (er2) { ok = false; } }
      b.disabled = false; b.textContent = ok ? '✓ Copié (' + t.length + ' car.)' : '✗ Copie impossible'; setTimeout(() => { b.textContent = avant; }, 3500);
      if (!ok) { const zone = panneau.querySelector('#oo-lot'); if (zone) zone.value = t; }
    };
    panneau.querySelector('#oo-journal').onclick = () => { const e = lireEtat(); navigator.clipboard.writeText(JSON.stringify({ origen_obc_journal: true, etape: e && e.etape, statut: e && e.statut, ids: e && e.ids, journal: e && e.journal, pause: !!(e && e.pause), erreur: e && e.erreur, note: e && e.note, enFile: !!(e && e.enFile), retries: e && e.retries, page: location.pathname + location.search, heure: new Date().toLocaleTimeString('fr-FR'), version: VERSION }, null, 1)); };
    panneau.querySelector('#oo-refaire7').onclick = () => refaireDepuis(7);
    panneau.querySelector('#oo-refaire8').onclick = () => refaireDepuis(8);
    panneau.querySelector('#oo-refaire9').onclick = () => refaireDepuis(9);
    panneau.querySelector('#oo-refaire10').onclick = () => refaireDepuis(10);
    panneau.querySelector('#oo-recolte').onclick = (ev) => controleRecoltePesees(ev.currentTarget);
    panneau.querySelector('#oo-controle').onclick = (ev) => controlerLesSaisis(ev.currentTarget);
    panneau.querySelector('#oo-valider').onclick = (ev) => validerEnAttente(ev.currentTarget);
    panneau.querySelector('#oo-stop').onclick = () => { if (confirm('Effacer le lot en cours ? (Ce qui est déjà enregistré dans OBC reste enregistré.)')) { effacerEtat(); afficherEtat(); } };
    // déplaçable
    let dx = 0, dy = 0, drag = false; const tete = panneau.querySelector('#oo-tete');
    tete.onmousedown = (ev) => { drag = true; dx = ev.clientX - panneau.offsetLeft; dy = ev.clientY - panneau.offsetTop; ev.preventDefault(); };
    document.addEventListener('mousemove', (ev) => { if (!drag) return; panneau.style.left = Math.max(0, Math.min(innerWidth - 120, ev.clientX - dx)) + 'px'; panneau.style.top = Math.max(0, Math.min(innerHeight - 40, ev.clientY - dy)) + 'px'; panneau.style.right = 'auto'; });
    document.addEventListener('mouseup', () => { drag = false; });
    afficherEtat(); afficherFile(); verifierVersion();
  }
  // Prévient quand une version plus récente de l'automate est publiée (Tampermonkey met parfois des heures à la voir).
  async function verifierVersion() {
    try {
      const r = await fetch('https://nabiouague-cpu.github.io/eco-traca/automate/origen-obc-automate.user.js?t=' + Date.now(), { cache: 'no-store' }); const t = await r.text();
      const m = t.match(/@version\s+([0-9.]+)/); if (!m || m[1] === VERSION) return;
      const z = document.getElementById('oo-version'); if (!z) return;
      z.style.display = 'block'; z.innerHTML = '⚠ Version ' + m[1] + ' disponible (tu as ' + VERSION + ') : <a href="https://nabiouague-cpu.github.io/eco-traca/automate/origen-obc-automate.user.js" target="_blank" style="color:#B3261E;font-weight:700">cliquer ici pour mettre à jour</a>, puis recharger cette page.';
    } catch (er) { /* hors ligne : pas de bannière */ }
  }
  // Croix « fermer » : masque un message d'erreur / d'information du panneau (n'efface ni les lots à reprendre ni la file).
  const croix = (cle) => '<span data-oo-x="' + cle + '" title="Fermer ce message" style="float:right;cursor:pointer;font-weight:700;font-size:14px;line-height:1;padding:0 4px;margin-left:6px">✕</span>';
  const signatureEchecs = (f) => Object.values(f.echecsLots || {}).map((x) => x.num + '|' + x.texte).join(';');
  document.addEventListener('click', (ev) => {
    const x = ev.target && ev.target.closest && ev.target.closest('[data-oo-x]'); if (!x) return;
    ev.preventDefault(); ev.stopPropagation(); const cle = x.getAttribute('data-oo-x');
    if (cle === 'erreur') { const e = lireEtat(); if (e) { e.erreurVue = e.erreur; ecrireEtat(e); } }
    else { const f = lireFile();
      if (cle === 'api') f.erreurApi = null; else if (cle === 'dernier') f.dernier = ''; else if (cle === 'rattr') f.rattrapes = []; else if (cle === 'echecs') f.echecsVus = signatureEchecs(f); else if (cle === 'resultat') delete f.resultat;
      ecrireFile(f); }
    afficherEtat(); afficherFile();
  }, true);
  function afficherFile() {
    const z = document.getElementById('oo-file-etat'); if (!z) return; const f = lireFile();
    const tok = document.getElementById('oo-token'); if (tok) tok.style.display = f.token ? 'none' : '';
    const auto = document.getElementById('oo-auto'); if (auto && f.auto === false) auto.checked = false;
    z.innerHTML = (f.actif ? '<b style="color:#1f7a4d">en marche</b> — ' + (f.saisis || 0) + ' saisi(s), ' + nbEchecs(f) + ' échec(s) à reprendre' + ((f.rattrapes || []).length ? ', ' + f.rattrapes.length + ' rattrapé(s)' : '') : 'arrêtée' + (f.token ? ' — liaison ✓' : '')) + (f.erreurApi ? '<div style="color:#B3261E">' + croix('api') + '⚠ ' + f.erreurApi + '</div>' : '') + (f.dernier ? '<div style="color:#0E3B36;font-weight:700">' + croix('dernier') + f.dernier + '</div>' : '')
      + ((f.rattrapes || []).length ? '<div style="margin-top:4px;padding:6px 8px;border-radius:8px;background:#fff6e0;color:#8f5209;font-size:11.5px;max-height:140px;overflow-y:auto;word-break:break-word;user-select:text">'+ croix('rattr') + '<b>✓ Échecs rattrapés (validés après reprise)</b>' + f.rattrapes.map((x) => '<div>' + x.num + ' — ' + x.texte + ' <i>(rattrapé à ' + x.quand + ')</i></div>').join('') + '</div>' : '')
      + (nbEchecs(f) && f.echecsVus !== signatureEchecs(f) ? '<div style="margin-top:4px;padding:6px 8px;border-radius:8px;background:#fdecea;color:#B3261E;font-size:11.5px;max-height:240px;overflow-y:auto;word-break:break-word;user-select:text">' + croix('echecs') + '<b>✗ À reprendre (' + nbEchecs(f) + ') — fais défiler, ou « 📋 Copier les échecs »</b>' + Object.values(f.echecsLots).map((x) => '<div style="border-top:1px solid #f0c9c6;margin-top:4px;padding-top:4px"><b>' + x.num + '</b> — ' + String(x.texte).slice(0, 600) + (String(x.texte).length > 600 ? ' […]' : '') + '</div>').join('') + '</div>' : '');
  }
  // Indique quel bouton « Refaire à partir de… » correspond à l'erreur affichée, et le met en évidence.
  function majConseil(e) {
    const cz = document.getElementById('oo-conseil'); let k = 0; const m = (e && e.erreur) || '';
    if (/Détails pesée|fournisseur du bordereau|origine|livraison/i.test(m)) k = 8; else if (/poids à zéro|pesée|Pesée/.test(m)) k = 9; else if (/ordereau|Contrôle OBC/.test(m)) k = 10;
    [8, 9, 10].forEach((j) => { const b = document.getElementById('oo-refaire' + j); if (b) { b.style.background = j === k ? '#B3261E' : '#fff'; b.style.color = j === k ? '#fff' : '#B3261E'; b.style.fontWeight = j === k ? '700' : '400'; } });
    if (cz) { if (k) { cz.style.display = 'block'; cz.innerHTML = '💡 Conseil : clique <b>« ↩ ' + (k === 8 ? '1 · Données livraison' : k === 9 ? '2 · Pesée' : '3 · Bordereau') + ' »</b> (en rouge ci-dessous). Noah supprime ce qui est après, puis refait avec ORIGEN.'; } else cz.style.display = 'none'; }
  }
  function afficherEtat() {
    if (!zoneEtat) return;
    const e = lireEtat();
    majConseil(e);
    if (!e) { const rs = lireFile().resultat; zoneEtat.innerHTML = rs ? '<div style="padding:8px 10px;border-radius:8px;font-weight:700;background:' + (rs.ok ? '#e3f4ea;color:#1f7a4d' : '#fdecea;color:#B3261E') + '">' + croix('resultat') + (rs.ok ? '✓ TERMINÉ — ' : '✗ ') + rs.texte + '<div style="font-weight:400;font-size:11px">à ' + rs.quand + ' · Noah ne fait plus rien</div></div>' : '<span style="color:#5b6b68">Aucun lot. Colle un lot ORIGEN puis « Démarrer ».</span>'; return; }
    { const bp = document.getElementById('oo-pause'); if (bp) { bp.textContent = e.pause ? '▶ Reprendre' : 'Pause'; bp.style.background = e.pause ? '#ffe9c2' : '#fff'; bp.style.borderColor = e.pause ? '#e0a030' : '#cfd8d4'; bp.style.fontWeight = e.pause ? '700' : '400'; } }
    const lignes = ETAPES.map((n, i) => {
      const k = i + 1; let s = '○';
      if (k < e.etape) s = '✓'; else if (k === e.etape) s = e.statut === 'attente_enregistrement' ? '✎' : '▶';
      return (k === e.etape ? '<b>' : '') + s + ' ' + k + '. ' + n + (e.fait && e.fait[k] ? ' <span style="color:#5b6b68">(' + e.fait[k] + ')</span>' : '') + (k === e.etape ? '</b>' : '');
    });
    const tete = '<div style="font-weight:700;margin-bottom:4px;">' + (e.lot.connaissement.numero || '') + ' — ' + (e.lot.cooperative.sigle || '') + '</div>';
    let message = '';
    if (!e.erreur && e.erreurVue) { e.erreurVue = null; ecrireEtat(e); }
    if (e.erreur && e.erreur !== e.erreurVue) message = '<div style="color:#B3261E;margin-top:8px;">' + croix('erreur') + '⚠ ' + e.erreur + '</div>';
    else if (e.pause) message = '<div style="color:#8a4b00;margin-top:8px;background:#ffe9c2;border:1px solid #e0a030;padding:8px 10px;border-radius:8px;font-weight:700;">⏸ NOAH EST EN PAUSE : il n\'avance pas. Clique « ▶ Reprendre » (ou « Continuer »).</div>';
    else if (e.statut === 'attente_enregistrement') message = '<div style="color:#0E3B36;margin-top:8px;background:#fff6d6;padding:6px 8px;border-radius:8px;">✎ Formulaire rempli : <b>vérifie, puis clique « Enregistrer » dans OBC</b>. Le robot vérifie l\'enregistrement et enchaîne tout seul. ' + (e.note || '') + '</div>';
    else if (e.statut === 'termine') message = '<div style="color:#1f7a4d;margin-top:8px;font-weight:700;">✓ Les 10 étapes sont faites. ' + (e.note || '') + '</div>' + (e.lot && e.lot.achat_id ? '<div style="margin-top:6px;"><a href="' + ORIGEN_URL + '#bordereau=' + encodeURIComponent(e.lot.achat_id) + '" target="_blank" style="color:#0E3B36;font-weight:700;">🖨 Imprimer le bordereau (ORIGEN)</a></div>' : '');
    else if (e.note) message = '<div style="color:#5b6b68;margin-top:8px;">' + e.note + '</div>';
    zoneEtat.innerHTML = tete + lignes.join('<br>') + message + (e.journal && e.journal.length ? '<div style="color:#5b6b68;margin-top:6px;font-size:11px;">' + e.journal[e.journal.length - 1] + '</div>' : '');
  }
  function demarrer() {
    let lot; try { lot = JSON.parse(zoneTexte.value.trim()); } catch (e) { alert('Le texte collé n\'est pas un lot ORIGEN valide.'); return; }
    if (!lot || !lot.origen_obc_lot) { alert('Ce n\'est pas un lot « Saisir dans OBC » d\'ORIGEN.'); return; }
    ecrireEtat({ v10: true, lot, etape: 1, statut: 'a_faire', ids: {}, fait: {}, journal: [], pause: false, erreur: null, note: '' });
    zoneTexte.value = '';
    afficherEtat(); boucle();
  }

  // ---------- accès OBC ----------
  // OBC répond parfois lentement ou coupe la connexion (« Failed to fetch ») : délai de 30 s par essai et 3 essais avant d'abandonner.
  async function obcFetch(url) {
    let derniere = null;
    for (let essai = 0; essai < 3; essai++) {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 30000);
      try { const r = await fetch(url, { credentials: 'same-origin', headers: { 'X-Requested-With': 'XMLHttpRequest' }, signal: ctl.signal }); clearTimeout(t); if ((r.status >= 500 || r.status === 403 || r.status === 429) && essai < 2) { derniere = new Error('HTTP ' + r.status); await dormir(r.status === 403 ? 6000 : 3000); continue; } return r; }
      catch (err) { clearTimeout(t); derniere = err; await dormir(3000); }
    }
    throw new Error('OBC ne répond pas (' + (derniere && derniere.message ? derniere.message : 'réseau') + ') sur ' + url.split('?')[0] + ' : patiente un instant puis « Continuer »');
  }
  // Lecture du corps d'une réponse OBC avec délai : une page qui s'arrête au milieu du chargement bloquait Noah sans un mot.
  const lireCorps = (r, mode, url) => { let t; return Promise.race([r[mode](), new Promise((_, rej) => { t = setTimeout(() => rej(new Error('OBC ne répond pas (page trop longue à charger) sur ' + url.split('?')[0])), 40000); })]).finally(() => clearTimeout(t)); };
  async function getJson(url) { const r = await obcFetch(url); if (!r.ok) throw new Error('HTTP ' + r.status + ' sur ' + url.split('?')[0] + (r.status === 403 || r.status === 401 ? ' — session OBC expirée : reconnecte-toi puis « Continuer »' : '')); const j = await lireCorps(r, 'json', url); if (Array.isArray(j)) return j; if (j && typeof j === 'object') { const arr = Object.values(j).find(Array.isArray); if (arr) return arr; } return []; }
  const jsonVal = (x) => x == null ? '' : String(x.Value ?? x.value ?? x.producteur_id ?? x.Id ?? x.id ?? ''); const jsonTxt = (x) => x == null ? '' : String(x.Text ?? x.text ?? x.producteur_nom_long ?? x.Nom ?? x.nom ?? x.Name ?? x.name ?? '');
  async function getHtml(url) { const r = await obcFetch(url); if (!r.ok) throw new Error('HTTP ' + r.status + ' sur ' + url.split('?')[0] + (r.status === 403 || r.status === 401 ? ' — OBC a refusé la lecture (session expirée ou blocage passager)' : '')); return new DOMParser().parseFromString(await lireCorps(r, 'text', url), 'text/html'); }
  const lignesTable = (doc) => [...doc.querySelectorAll('table tbody tr')].map((tr) => ({ tr, c: [...tr.querySelectorAll('td')].map((td) => td.innerText.trim()) })).filter((l) => l.c.length > 3);
  function connecte() { return !/\/Account\/Login/i.test(location.pathname) && !!document.querySelector('#logoutForm'); }

  async function attendre(fn, max, pas) { const t0 = Date.now(); while (Date.now() - t0 < (max || ATTENTE_MAX)) { const v = fn(); if (v) return v; await dormir(pas || 250); } return null; }
  // test : RegExp (sur le texte brut), fonction (texte normalisé → bool) ou chaîne (contenue, sans accents ni casse)
  function optionParTexte(sel, test) { if (!sel) return null; const f = test instanceof RegExp ? (t) => test.test(t) : typeof test === 'function' ? (t) => test(N(t)) : (t) => N(t).includes(N(test)); return [...sel.options].find((o) => o.value !== '' && f(o.text)) || null; }
  const exact = (v) => { const n = N(v); return (t) => t === n; };
  async function attendreOption(sel, test) { return attendre(() => optionParTexte(sel, test), ATTENTE_MAX, 300); }
  function setInput(el, v) { if (!el) return; el.value = v == null ? '' : String(v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('focusout', { bubbles: true })); try { if (el.type !== 'hidden' && !el.readOnly && !el.disabled) { el.focus(); el.blur(); el.dispatchEvent(new FocusEvent('focus')); el.dispatchEvent(new FocusEvent('blur')); } } catch (e) { /* ignoré */ } /* OBC recalcule poids brut, net, sacs manquants… quand on quitte le champ */ }
  // Redessine les listes à choix d'OBC (elles remplissent leur valeur sans toujours rafraîchir l'affichage).
  function rafraichirListes(form) { const jq = $(); if (!jq || !jq.fn || !jq.fn.selectpicker || !form) return; [...form.querySelectorAll('select')].forEach((s) => { try { jq(s).selectpicker('refresh'); } catch (e) { /* liste non initialisée */ } }); }
  function setSelect(el, value) {
    if (!el) return false;
    const v = String(value);
    const opt = [...el.options].find((o) => o.value === v); if (!opt) return false;
    [...el.options].forEach((o) => { o.selected = (o === opt); }); el.value = v;
    const jq = $();
    if (jq && jq.fn && jq.fn.selectpicker) { try { jq(el).selectpicker('val', v); } catch (e) { /* liste non initialisée */ } try { jq(el).selectpicker('refresh'); } catch (e) { /* idem */ } }
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (jq) { try { jq(el).trigger('change'); } catch (e) { /* ignoré */ } }
    // mémorise la valeur voulue : OBC réinitialise parfois ses listes après coup, on la réapplique (voir reappliquer)
    el.dataset.origenVal = v;
    return true;
  }
  // Réapplique les valeurs voulues sur les listes du formulaire après un délai (si OBC les a réinitialisées) ; renvoie ce qui manque encore.
  async function reappliquer(form, ms) {
    // OBC recharge ses listes dépendantes (producteur → parcelle, coopérative → poste comptable…) et EFFACE alors la valeur choisie en aval.
    // On réapplique donc dans l'ordre du formulaire, en attendant que chaque liste soit rechargée, puis on recommence tant que quelque chose a bougé.
    let manques = [];
    rafraichirListes(form);
    // 9 passes (au lieu de 6) et une attente encore un peu plus longue par liste : certaines paires de listes en cascade d'OBC
    // (ex. gros traitant rattaché / poste comptable de la fiche coopérative) se renvoient la réinitialisation l'une l'autre et
    // mettent parfois plus de temps à se stabiliser que les 6 passes précédentes ne le permettaient (24/11/2026).
    for (let passe = 0; passe < 9; passe++) {
      await dormir(passe === 0 ? (ms || 800) : 800); manques = []; let modifie = false;
      for (const el of [...form.querySelectorAll('select[data-origen-val]')]) {
        const v = el.dataset.origenVal; if (el.value === v) continue;
        let ok = setSelect(el, v);
        if (!ok) { await attendre(() => [...el.options].some((o) => o.value === v), 9000, 300); ok = setSelect(el, v); }
        modifie = true; await dormir(1600); // laisse OBC recharger les listes qui dépendent de celle-ci
        if (!ok) manques.push(el.id);
      }
      if (!modifie) break; // tout est en place et stable
    }
    await dormir(600);
    [...form.querySelectorAll('select[data-origen-val]')].forEach((el) => { if (el.value !== el.dataset.origenVal && !manques.includes(el.id)) manques.push(el.id); });
    rafraichirListes(form);
    return manques;
  }
  async function setSelectTexte(el, test, libelle, affiche) { const o = await attendreOption(el, test); if (!o) throw new Error(libelle + ' : « ' + (affiche || (test instanceof RegExp ? test.source : typeof test === 'function' ? '?' : test)) + ' » non reconnu dans la liste OBC' + (/^(Origine|Destination)$/.test(libelle) ? ' : cette liste est un référentiel d\'OBC qui ne se remplit pas toute seule. Ajoute « ' + (affiche || '') + ' » dans OBC (Agro > Paramétrage > ' + libelle + '), puis « Continuer ».' : '')); setSelect(el, o.value); return o; }
  // Entité : déjà ECORIGINE dans OBC ; la changer déclenche le rechargement de toutes les listes (et efface les sélections).
  function setEntite(el) { if (!el) return; if (String(el.value) !== ENTITE) setSelect(el, ENTITE); }
  // Attend qu'une liste ait fini de se (re)charger : nombre d'options stable pendant 1,2 s et au moins une valeur.
  async function listeStable(el) { let n = -1, stableDepuis = 0; const t0 = Date.now(); while (Date.now() - t0 < ATTENTE_MAX) { const m = el ? el.options.length : 0; if (m === n && m > 1) { if (Date.now() - stableDepuis > 800) return true; } else { n = m; stableDepuis = Date.now(); } await dormir(200); } return el && el.options.length > 1; }
  function setRadio(id) { const el = document.getElementById(id); if (!el) return; el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); }
  const q = (s) => document.querySelector(s);

  // Ouvre le formulaire de création de l'étape k sur la page courante (ou navigue d'abord vers la bonne page).
  // NB : la page /Create ouverte seule est un formulaire brut (sans les scripts d'OBC : listes en cascade absentes) : on passe toujours par le bouton « Nouveau » de la page Historique.
  // Les pages « Historique » d'OBC mettent plus de 2 minutes à s'afficher quand elles listent tout : on ouvre la page avec un filtre sans résultat, elle charge en quelques secondes et le bouton « Nouveau » y est aussi.
  const pageLegere = (k) => (k >= 5 || k === 1 || k === 3 ? '?filter=ZZ-ORIGEN-AUCUN&pageSize=10' : (k === 2 || k === 4) ? '?isProjetProv=0&filterEntite=' + ENTITE + '&filtrePosteComptable=&filter=ZZ-ORIGEN-AUCUN&pageSize=10' : '');
  const surPageLegere = () => /ZZ-ORIGEN-AUCUN|origenlight=1/.test(location.search);
  // La liste des bordereaux répond « HTTP 500 » quand le filtre ne renvoie rien (OBC, nov. 2026) : pour ouvrir le formulaire « Nouveau » on la filtre donc sur un n° qui existe (CCC d'un bordereau déjà saisi), sinon on prend la page complète.
  async function pageLegereBordereau() {
    const ee = lireEtat(); const ccc = ee && ee.lot && ee.lot.cooperative && ee.lot.cooperative.ccc;
    for (const f of [ccc, 'SC020284', 'SC111273'].filter(Boolean)) { try { const d = await getHtml('/AgroAchatBordereauReception/Index?filter=' + encodeURIComponent(f) + '&pageSize=10'); if (lignesTable(d).length) return '?filter=' + encodeURIComponent(f) + '&pageSize=10&origenlight=1'; } catch (er) { /* filtre sans résultat : on essaie le suivant */ } }
    return '';
  }
  async function ouvrirFormulaire(k) {
    if (q(FORMS[k - 1])) return q(FORMS[k - 1]);
    const surPage = location.pathname.toLowerCase().startsWith(PAGES[k - 1].toLowerCase());
    // OBC renvoie parfois vers /AgroParametrage/Index?xMenuParam=… (page d'accueil du module) : on utilise alors le bouton / le lien de menu présent sur cette page.
    const cleNav = 'origen_obc_nav' + k;
    const nav = (delta) => { let n = 0; try { n = Math.max(0, Number(sessionStorage.getItem(cleNav) || 0) + delta); if (delta < 0) n = 0; sessionStorage.setItem(cleNav, String(n)); } catch (er) { n = delta > 0 ? 1 : 0; } return n; };
    if (surPage) nav(-1);
    else if (!(/^\/agroparametrage\/index/i.test(location.pathname) && await attendre(() => q(BTN_NOUVEAU[k - 1]), 8000))) {
      const n = nav(1);
      if (n > 3) { nav(-1); throw new Error('OBC ne reste pas sur ' + PAGES[k - 1] + ' (page atteinte : ' + location.pathname + location.search + ') : ouvre cette page à la main dans OBC, puis « Continuer ».'); }
      // comme une personne : on clique l'entrée du menu si elle existe (OBC y met son contexte de menu), sinon adresse directe
      const lien = document.querySelector('a[href^="' + PAGES[k - 1] + '"]');
      if (lien && n > 1) lien.click(); else location.href = PAGES[k - 1] + (k === 10 ? await pageLegereBordereau() : pageLegere(k));
      return null;
    } else nav(-1);
    const enErreur = () => /Une erreur est survenue/.test((document.body && document.body.innerText) || '');
    // OBC affiche parfois « Impossible d'afficher la page » (chargement échoué, bouton « Réessayer ») : Noah clique lui-même « Réessayer » (4 fois au plus, toutes les 8 s).
    const overlayOBC = () => /Impossible d.afficher la page/i.test((document.body && document.body.innerText) || '');
    let clicsRe = 0, dernierRe = 0;
    const btn = await attendre(() => { const b = q(BTN_NOUVEAU[k - 1]); if (b) return b;
      if (overlayOBC() && clicsRe < 4 && Date.now() - dernierRe > 8000) { const r = [...document.querySelectorAll('button, a')].find((x) => visible(x) && !x.closest('#origen-obc') && /R[ée]essayer/i.test(x.textContent || '')); if (r) { clicsRe++; dernierRe = Date.now(); { const ee = lireEtat(); if (ee) journal(ee, ETAPES[k - 1] + ' : OBC « Impossible d\'afficher la page », clic sur Réessayer (' + clicsRe + '/4)'); } r.click(); } }
      return enErreur() ? 'erreur' : null; }, surPageLegere() ? 15000 : 60000);
    // Contrôle : si le bouton « Nouveau » manque sur la page allégée, on rouvre une fois la page complète (comportement d'avant) au lieu d'échouer.
    { const cleP = 'origen_obc_plein' + k;
      if (!btn && surPageLegere()) { let deja = false; try { deja = sessionStorage.getItem(cleP) === '1'; sessionStorage.setItem(cleP, '1'); } catch (er) { deja = true; } if (!deja) { const ee = lireEtat(); if (ee) journal(ee, ETAPES[k - 1] + ' : bouton « Nouveau » absent de la page allégée, ouverture de la page complète'); location.href = PAGES[k - 1]; return null; } }
      if (btn && btn !== 'erreur') { try { sessionStorage.removeItem(cleP); } catch (er) { /* ignoré */ } } }
    if (btn === 'erreur') throw new Error('La page « ' + ETAPES[k - 1] + ' » d\'OBC est en erreur : OBC plante à l\'affichage de sa liste (un enregistrement a une donnée vide, souvent une parcelle sans code). Corrige cet enregistrement dans OBC, puis « Continuer ».');
    if (!btn && overlayOBC()) throw new Error('OBC ne répond pas : la page « ' + ETAPES[k - 1] + ' » n\'a pas pu s\'afficher (message OBC « Impossible d\'afficher la page »)');
    if (!btn) throw new Error('Bouton « Nouveau » introuvable sur ' + PAGES[k - 1]);
    btn.click();
    const f = await attendre(() => q(FORMS[k - 1]), ATTENTE_MAX);
    if (!f) throw new Error('Le formulaire ne s\'est pas ouvert (' + FORMS[k - 1] + ')');
    await dormir(500);
    return f;
  }

  // ---------- recherches d'existence ----------
  async function trouverFournisseur(lot) {
    const ccc = String(lot.cooperative.ccc || '').toUpperCase();
    const parse = (doc) => lignesTable(doc).map((l) => ({ nom: l.c[2], code: l.c[3], poste: l.c[9] || '', id: (l.c[10] || '').trim() })).filter((r) => r.id);
    const mot = N(lot.cooperative.sigle).split(' ').find((m) => m.length >= 3) || N(lot.cooperative.sigle).split(' ')[0] || '';
    let rows = parse(await getHtml('/Fournisseur/Index?isProjetProv=0&filterEntite=' + ENTITE + '&filtrePosteComptable=&filter=' + encodeURIComponent(mot) + '&pageSize=100'));
    const estCoop = (x) => (ccc && x.poste.toUpperCase().includes(ccc)) || N(x.code) === N(lot.cooperative.sigle) || N(x.nom) === N(lot.cooperative.nom_complet) || (N(x.code).startsWith(N(lot.cooperative.sigle) + ' ') && ccc && x.poste.toUpperCase().includes(ccc));
    let r = rows.find((x) => ccc && x.poste.toUpperCase().includes(ccc)) || rows.find((x) => N(x.code) === N(lot.cooperative.sigle) || N(x.nom) === N(lot.cooperative.nom_complet));
    if (!r && ccc) { rows = parse(await getHtml('/Fournisseur/Index?isProjetProv=0&filterEntite=' + ENTITE + '&filtrePosteComptable=&filter=' + encodeURIComponent(ccc) + '&pageSize=100')); r = rows.find((x) => x.poste.toUpperCase().includes(ccc)); }
    if (!r && ccc) { rows = parse(await getHtml('/Fournisseur/Index?isProjetProv=0&filterEntite=' + ENTITE + '&filtrePosteComptable=&filter=&pageSize=5000')); r = rows.find((x) => x.poste.toUpperCase().includes(ccc)); }
    if (!r) return null;
    // Une fiche par gros traitant : le gros traitant d'OBC est rattaché à la FICHE fournisseur (un seul par fiche). Une coopérative qui décharge chez deux traitants (JATROPHAR : Awahus et Sitapa)
    // a donc une fiche par traitant. Si le lot a un traitant reconnu par OBC et que la fiche trouvée est rattachée à un AUTRE traitant, on cherche la fiche du bon traitant ; à défaut, on en crée une (code « SIGLE TRAITANT »).
    // Fiche sans traitant, ou traitant du lot inconnu d'OBC : comportement d'avant (on garde la fiche trouvée).
    const voulu = traitantVoulu(lot); lot._fiche_suffixe = '';
    if (!voulu) return r;
    const fiches = rows.filter(estCoop); if (!fiches.some((x) => x.id === r.id)) fiches.unshift(r);
    let valide = false;
    for (const x of fiches) {
      const t = await traitantDeFiche(x.id); x.traitant = t.choisi;
      const opt = t.options.find((o) => N(o) === N(voulu)) || t.options.find((o) => { const on = N(o); return on.length >= 3 && (N(voulu).includes(on) || on.includes(N(voulu))); });
      if (opt) valide = true; x.voulu_opt = opt || '';
      if (opt && N(t.choisi) === N(opt)) return x;
    }
    if (!valide) return r;
    if (fiches.every((x) => !x.traitant)) return r;
    lot._fiche_suffixe = String(voulu).replace(/\s+/g, ' ').trim().toUpperCase();
    return null;
  }
  // Gros traitant visé pour ce lot (nom lisible), '' si coopérative en propre ou sans traitant.
  function traitantVoulu(lot) {
    if (coopEnPropre(lot)) return '';
    const gt = grosTraitantCible(lot); if (gt) return gt.nom;
    for (const cand of (lot.cooperative.gros_traitants || [])) { const s = String(cand || '').trim(); if (N(s).length >= 3 && !/^COOPS?\b/i.test(N(s))) return s; }
    return '';
  }
  // Gros traitant rattaché à une fiche fournisseur d'OBC + liste des traitants proposés (lus dans la fiche d'édition, sans rien modifier).
  const _cacheFiches = {};
  async function traitantDeFiche(id) {
    if (_cacheFiches[id]) return _cacheFiches[id];
    let res = { choisi: '', options: [] };
    try { const doc = await getHtml('/Fournisseur/Edit?id=' + encodeURIComponent(id)); const s = doc.querySelector('#txtid_fournisseur_agro_gros_traitantAdd') || doc.querySelector('[name="x_fournisseur.id_fournisseur_agro_gros_traitant"]');
      if (s) { const opts = [...s.options].filter((o) => o.value !== ''); const sel = opts.find((o) => o.selected && o.value !== ''); res = { choisi: sel ? sel.text.trim() : '', options: opts.map((o) => o.text.trim()) }; } } catch (er) { /* fiche illisible : on garde le comportement d'avant */ }
    return (_cacheFiches[id] = res);
  }
  // 0.4.78 : le filtre d'OBC ne prend qu'UN mot. Chercher sur le 1er mot d'un nom comme « COOP-CA FOUDANRA » ou « COMPAGNIE ABDUL TRANSPORT » ramène des dizaines de transporteurs : la liste est tronquée,
  // le transporteur qu'on vient d'enregistrer n'y apparaît plus, Noah croit que l'enregistrement est « sans effet » (13/12/2026 : COOP-CA WENDE, COOP-CA FOUDANRA) ou en recrée un. On cherche donc sur le mot le plus distinctif.
  const MOTS_COURANTS_TRANSP = ['COOP-CA', 'COOPCA', 'COOP', 'CA', 'SCOOPS', 'SCOOP', 'SOCIETE', 'COOPERATIVE', 'COMPAGNIE', 'TRANSPORT', 'TRANSPORTS', 'TRANSPORTEUR', 'ETS', 'ETABLISSEMENT', 'ETABLISSEMENTS', 'STE', 'SARL', 'SA', 'SAS', 'GROUPE', 'DE', 'DU', 'DES', 'LA', 'LE', 'ET', 'AND', 'ET-FILS', 'FILS', 'SERVICES', 'SERVICE', 'LOGISTIQUE', 'CI'];
  function motTransporteur(nom) {
    const mots = N(nom).split(' ').filter(Boolean); if (!mots.length) return '';
    const utiles = mots.filter((m) => m.length >= 3 && !MOTS_COURANTS_TRANSP.includes(m));
    return utiles.length ? utiles.reduce((a, b) => (b.length > a.length ? b : a)) : mots[0];
  }
  async function listerTransporteurs(nom) {
    const doc = await getHtml('/AgroParametrageTransporteur/GetAllAgroTransporteurs?id_entite=&filter=' + encodeURIComponent(nom));
    return lignesTable(doc).map((l) => ({ nom: l.c[2], code: l.c[3], veh: l.c[4], rem: l.c[5], chauffeur: l.c[6] })).filter((r) => r.nom);
  }
  function choisirTransporteur(lot, rows) {
    const base = N(lot.transporteur.nom); if (!base) return { existant: null, nouveauNom: '' };
    // OBC complète le nom du transporteur avec le dernier mot du nom du chauffeur (« ZOUNGRANA ABDOULAYE » devient « ZOUNGRANA ABDOULAYE SIAKA ») et garde le nom saisi comme CODE.
    const memeNom = rows.filter((r) => N(r.nom) === base || N(r.nom).replace(/ \d+$/, '') === base || N(r.code) === base || N(r.code).replace(/ \d+$/, '') === base || N(r.nom).startsWith(base + ' '));
    const veh = PLAQUE(lot.transporteur.immat_vehicule), rem = PLAQUE(lot.transporteur.immat_remorque), chauf = N(lot.transporteur.chauffeur);
    const existant = memeNom.find((r) => PLAQUE(r.veh) === veh && PLAQUE(r.rem) === rem) || memeNom.find((r) => N(r.code) === base && chauf && N(r.chauffeur) === chauf) || null;
    if (existant) return { existant, nouveauNom: '' };
    if (!memeNom.length) return { existant: null, nouveauNom: lot.transporteur.nom.trim() };
    const nums = memeNom.map((r) => { const m = N(r.nom).match(/ (\d+)$/); return m ? Number(m[1]) : 1; });
    return { existant: null, nouveauNom: lot.transporteur.nom.trim() + ' ' + (Math.max(...nums) + 1) };
  }
  // Campagne : lue dans la liste du formulaire déjà ouvert (aucun chargement de page supplémentaire).
  function campagneDansListe(sel, lot) {
    if (!sel) throw new Error('Liste des campagnes introuvable');
    const cle = String(lot.campagne.nom || '').match(/\d{2}\s*-\s*\d{2}/); const test = cle ? cle[0].replace(/\s/g, '') : lot.campagne.nom;
    const o = [...sel.options].find((x) => x.value && N(x.text).replace(/ /g, '').includes(N(test).replace(/ /g, '')) && !/interm/i.test(x.text) === !/interm/i.test(lot.campagne.recolte));
    if (!o) throw new Error('Campagne « ' + lot.campagne.nom + ' » introuvable dans OBC');
    return o.value;
  }
  function fixerCampagne(e) { const sel = q('#txtcampagne_idAdd'); if (!e.ids.campagne_id) e.ids.campagne_id = campagneDansListe(sel, e.lot); setSelect(sel, e.ids.campagne_id); }

  // ---------- les 10 étapes ----------
  // Étape 1 : compte tiers de la coopérative (Plan comptable tiers entité → Nouveau compte tiers).
  // N° compte = code CCC ; intitulé = sigle de la coopérative ; classe 4 ; catégorie Fournisseur ; compte général 401110000 - Fournisseur Exploitation.
  async function trouverCompteTiers(ccc) {
    const plan = await getJson('/AppMethods1/LoadPlanComptableEntiteTiersFournisseurByEntiteId?EntiteId=' + ENTITE);
    return plan.find((p) => String(p.Value || '').trim().toUpperCase() === String(ccc).toUpperCase()) || null;
  }
  // Création d'un compte tiers (formulaire « Nouveau compte tiers ») : k = n° de l'étape qui porte le formulaire.
  async function creerCompteTiers(e, k, ccc, intitule) {
    const f = await ouvrirFormulaire(k); if (!f) return 'navigation';
    const ent = q('#txtid_entitePlanComptableTiersEntiteAdd');
    if (ent && !/^ECORIGINE/i.test((ent.options[ent.selectedIndex] || {}).text || '')) await setSelectTexte(ent, /^ECORIGINE/i, 'Entité');
    await setSelectTexte(q('#txtplan_comptable_entite_natureAdd'), /^CLASSE 4/i, 'Classe');
    await dormir(800); await listeStable(q('#txtplan_comptable_entite_parentAdd'));
    await setSelectTexte(q('#txtplan_comptable_entite_parentAdd'), new RegExp('^' + COMPTE_GENERAL + '\\b'), 'Compte général', COMPTE_GENERAL + ' - Fournisseur Exploitation');
    await setSelectTexte(q('#txtplan_comptable_entite_type_tiersAdd'), exact('Fournisseur'), 'Catégorie tiers', 'Fournisseur');
    setInput(q('#txtplan_comptable_entite_numeroAdd'), ccc); setInput(q('#txtplan_comptable_entite_nomAdd'), intitule);
    { const m = await reappliquer(f); if (m.length) throw new Error('Liste non prise en compte par OBC : ' + m.join(', ')); }
    return 'rempli';
  }
  // Gros traitants à créer dans OBC s'ils y manquent. Un nouveau code est donné même si l'entreprise existe déjà comme simple fournisseur (TOU002 TOUTON NEGOCE CI, SUC002 SUCDEN-CI : ces comptes restent intacts).
  const GROS_TRAITANTS = [{ cle: 'BOBBY VO', code: 'BOBB001', nom: 'BOBBY VO' }, { cle: 'SUCDEN', code: 'SUCD001', nom: 'SUCDEN' }, { cle: 'TOUTON', code: 'TOUT001', nom: 'TOUTON' }];
  // Cacao déchargé à SUV (UA10) : le responsable (SUCDEN ou ECORIGINE) est choisi camion par camion dans ORIGEN (Saisie OBC) et arrive dans le lot.
  const USINE_A_CHOIX = 'UA10';
  const usineDuLotCode = (lot) => String((lot.connaissement && lot.connaissement.usine_code) || '').toUpperCase();
  function responsableSuv(lot) {
    const r = String((lot.connaissement && lot.connaissement.responsable_suv) || '').toUpperCase();
    if (r !== 'SUCDEN' && r !== 'ECORIGINE') throw new Error('Cacao déchargé à SUV : responsable non choisi dans ORIGEN. Dans ORIGEN › Saisie OBC, choisis ECORIGINE ou SUCDEN sur la ligne du camion, puis renvoie-le à l\'automate.');
    return r;
  }
  // Affiliation prioritaire (ORIGEN) : coopérative affiliée à un traitant (ex. INVESTIR PLUS) déchargée à SUV. Le choix ECORIGINE/SUCDEN de SUV est une autre question ; le traitant d'affiliation doit exister dans OBC avant la coopérative.
  const affiliePrioritaire = (lot) => !!(lot.cooperative && lot.cooperative.affilie_prioritaire && String(lot.cooperative.traitant_a_creer || '').trim());
  function coopEnPropre(lot) { if (affiliePrioritaire(lot)) return false; return usineDuLotCode(lot) === USINE_A_CHOIX ? responsableSuv(lot) === 'ECORIGINE' : !!lot.cooperative.coop_propre; }
  function grosTraitantCible(lot) {
    const c = lot.cooperative;
    // Mémoire des gros traitants d'OBC tenue dans ORIGEN (table obc_traitants, envoyée dans le lot : c.traitants_obc). Les 3 traitants écrits en dur (GROS_TRAITANTS) ne servent plus que de secours pour un lot ancien.
    const mem = Array.isArray(c.traitants_obc) ? c.traitants_obc : [];
    const deMem = (m) => ({ cle: N(m.nom_obc), code: m.code || ((String(m.nom_obc).toUpperCase().replace(/[^A-Z0-9]/g, '') + 'XXXX').slice(0, 4) + '001'), nom: String(m.nom_obc).toUpperCase(), memoire: m });
    const parMem = (cand) => { const n = N(cand); if (!n) return null; return mem.find((m) => N(m.cle) === n) || mem.find((m) => N(m.cle).length >= 4 && (n.includes(N(m.cle)) || N(m.cle).includes(n))) || null; };
    if (usineDuLotCode(lot) === USINE_A_CHOIX && !affiliePrioritaire(lot)) { if (responsableSuv(lot) !== 'SUCDEN') return null; const m = mem.find((x) => N(x.nom_obc) === 'SUCDEN'); return m ? deMem(m) : GROS_TRAITANTS.find((x) => x.cle === 'SUCDEN'); }
    if (c.coop_propre && !affiliePrioritaire(lot)) return null;
    for (const cand of (c.gros_traitants || [])) { const m = parMem(cand); if (m) return deMem(m); }
    for (const cand of (c.gros_traitants || [])) { const n = N(cand); const g = GROS_TRAITANTS.find((x) => n.includes(x.cle)); if (g) return g; }
    // Traitant d'affiliation créé dans ORIGEN (Fournisseurs › Nouveau traitant), sans usine propre : créé dans OBC s'il manque. Code = 4 premières lettres + 001.
    const aff = String(c.traitant_a_creer || '').replace(/\s+/g, ' ').trim();
    if (aff && aff.length >= 3) { const lettres = aff.toUpperCase().replace(/[^A-Z0-9]/g, ''); return { cle: N(aff), code: (lettres.slice(0, 4) + 'XXXX').slice(0, 4) + '001', nom: aff.toUpperCase() }; }
    return null;
  }
  // Texte lisible du gros traitant visé par le lot (affiché dans les étapes « rien à créer »).
  function libelleTraitant(lot) {
    try { if (coopEnPropre(lot)) return 'coopérative en propre, aucun gros traitant'; const v = traitantVoulu(lot); return v ? 'gros traitant visé : ' + v + ' (déjà en place dans OBC)' : 'aucun gros traitant'; } catch (er) { return 'gros traitant non déterminé'; }
  }
  // Gros traitant déjà présent dans OBC sous son NOM (autre code possible : ex. INVESTIR PLUS = fiche n°80 passée en type GROS TRAITANT, code A03860606). OBC refuse deux fiches de même nom : on la réutilise.
  // Dit à ORIGEN que ce gros traitant existe dans OBC (nom, code, n° de fiche) : c'est la mémoire des traitants d'ORIGEN. Sans effet si ORIGEN ne le sait pas / réseau coupé.
  async function rapporterTraitant(g, ligne) {
    try { if (!g || !g.memoire || !ligne) return; const fid = Number(String((ligne.c && ligne.c[10]) || '').trim()) || null;
      if (g.memoire.statut === 'existe' && g.memoire.fournisseur_id && fid && Number(g.memoire.fournisseur_id) === fid) return;
      await api('traitant', { cle: g.memoire.cle, nom_obc: String((ligne.c && ligne.c[2]) || g.nom), code: String((ligne.c && ligne.c[3]) || g.code), fournisseur_id: fid }); } catch (er) { /* ignoré : mémoire d'ORIGEN mise à jour au prochain camion */ }
  }
  async function grosTraitantParNom(g) {
    const doc = await getHtml('/Fournisseur/Index?isProjetProv=0&filterEntite=' + ENTITE + '&filtrePosteComptable=&filter=' + encodeURIComponent(g.nom.split(' ')[0]) + '&pageSize=100');
    // Nom exact, nom avec tirets (INVESTIR PLUS existe déjà dans OBC comme coopérative : son gros traitant s'appelle « INVESTIR-PLUS », même compte A03860606), ou ancien nom + « GT ».
    // Comparaison STRICTE (les tirets comptent) : « INVESTIR PLUS » (coopérative) et « INVESTIR-PLUS » (gros traitant) sont deux fiches différentes.
    const K = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
    const noms = [K(g.nom), K(g.nom).replace(/ /g, '-'), K(g.nom + ' GT')];
    const lignes = lignesTable(doc).filter((x) => noms.indexOf(K(x.c[2])) >= 0);
    for (const l of lignes) {
      const id = (l.c[10] || '').trim(); if (!id) continue;
      const t = await traitantDeFiche(id);   // la fiche doit être proposée dans la liste des gros traitants de la fiche coopérative
      if (t.options.some((o) => K(o) === K(l.c[2]))) return l;
    }
    return null;
  }
  async function etapeGrosTraitantTiers(e) {
    const g = grosTraitantCible(e.lot);
    if (!g) { e.fait[1] = 'rien à créer : ' + libelleTraitant(e.lot); journal(e, 'Compte tiers gros traitant : rien à créer (' + libelleTraitant(e.lot) + ')'); return 'suivant'; }
    { const exn = await grosTraitantParNom(g); if (exn) { await rapporterTraitant(g, exn); e.fait[1] = 'gros traitant déjà dans OBC : ' + exn.c[2] + ' (' + exn.c[3] + ')'; journal(e, 'Gros traitant déjà dans OBC sous son nom : ' + exn.c[2] + ' (' + exn.c[3] + ') : pas de compte tiers à créer'); return 'suivant'; } }
    const ex = await trouverCompteTiers(g.code);
    if (ex) { e.fait[1] = 'déjà dans OBC : ' + (ex.Text || g.code); journal(e, 'Compte tiers gros traitant trouvé : ' + (ex.Text || g.code)); return 'suivant'; }
    if (e.statut === 'attente_enregistrement' || e.statut === 'verifier') return 'attendre';
    const r = await creerCompteTiers(e, 1, g.code, g.nom); if (r !== 'rempli') return r;
    e.note = 'Compte tiers du gros traitant ' + g.nom + ' (' + g.code + ') : classe 4, Fournisseur, compte général ' + COMPTE_GENERAL + '.'; return 'rempli';
  }
  // Champs que la règle d'OBC exige pour activer « Enregistrer » (formulaire fournisseur) : liste de ceux qui sont vides.
  function champsFournisseurVides() { return [['txttelephone_fournisseurAdd', 'Téléphone'], ['txtmobile_fournisseurAdd', 'Mobile'], ['txtville_fournisseurAdd', 'Ville'], ['txtadresse_geographique_fournisseurAdd', 'Adresse géographique'], ['txtcode_fournisseurAdd', 'Sigle'], ['txtnom_fournisseurAdd', 'Dénomination sociale']].filter(([id]) => { const el = document.getElementById(id); return !el || !String(el.value || '').trim(); }).map((x) => x[1]); }
  async function etapeGrosTraitant(e) {
    const g = grosTraitantCible(e.lot);
    if (!g) { e.fait[2] = 'rien à créer : ' + libelleTraitant(e.lot); journal(e, 'Gros traitant : rien à créer (' + libelleTraitant(e.lot) + ')'); return 'suivant'; }
    { const exn = await grosTraitantParNom(g); if (exn) { await rapporterTraitant(g, exn); e.fait[2] = 'déjà dans OBC : ' + exn.c[2]; journal(e, 'Gros traitant trouvé par son nom : ' + exn.c[2]); return 'suivant'; } }
    const doc = await getHtml('/Fournisseur/Index?isProjetProv=0&filterEntite=' + ENTITE + '&filtrePosteComptable=&filter=' + encodeURIComponent(g.nom.split(' ')[0]) + '&pageSize=100');
    const ex = lignesTable(doc).find((l) => N(l.c[3]) === N(g.code));   // par le code seulement : le même nom existe déjà sous un autre code (simple fournisseur)
    if (ex) { e.fait[2] = 'déjà dans OBC : ' + ex.c[2]; journal(e, 'Gros traitant trouvé : ' + ex.c[2]); return 'suivant'; }
    if (e.statut === 'attente_enregistrement' || e.statut === 'verifier') return 'attendre';
    const plan = await trouverCompteTiers(g.code);
    if (!plan) { e.erreur = 'Le compte tiers « ' + g.code + ' – ' + g.nom + ' » n\'existe pas encore dans OBC : crée-le d\'abord, puis « Continuer ».'; return 'stop'; }
    const f = await ouvrirFormulaire(2); if (!f) return 'navigation';
    setEntite(q('#txtid_entiteAdd'));
    const nomGT = (lignesTable(doc).some((l) => N(l.c[2]) === N(g.nom)) ? (/\s/.test(g.nom.trim()) ? g.nom.trim().replace(/\s+/g, '-') : g.nom + ' GT') : g.nom);   // nom déjà pris par une coopérative : OBC refuse deux fiches de même nom → on met des tirets (INVESTIR-PLUS)
    setInput(q('#txtnom_fournisseurAdd'), nomGT); setInput(q('#txtcode_fournisseurAdd'), g.code);   // la colonne « Code » de la liste = le sigle (ex. AWAH001)
    setSelect(q('#txtmode_reglement_fournisseurAdd'), '2'); setSelect(q('#txtsecteur_fournisseurAdd'), '1');
    setInput(q('#txtville_fournisseurAdd'), 'ABIDJAN'); setInput(q('#txtadresse_geographique_fournisseurAdd'), 'ABIDJAN');
    setRadio('txttype_fournisseur_agroAdd4');   // GROS TRAITANT
    // OBC n'active « Enregistrer » que si Téléphone ET Mobile sont renseignés : aucun numéro connu pour un gros traitant, on met un numéro à zéros (à corriger dans OBC si besoin).
    setInput(q('#txttelephone_fournisseurAdd'), '0000000000'); setInput(q('#txtmobile_fournisseurAdd'), '0000000000');
    await attendreOption(q('#txtnumero_poste_comptableAdd0'), new RegExp('^' + g.code + '\\b'));
    if (!setSelect(q('#txtnumero_poste_comptableAdd0'), g.code)) throw new Error('Poste comptable « ' + g.code + ' » non sélectionnable');
    setSelect(q('#txttype_prestation_achatAdd0'), '1');
    { const m = await reappliquer(f); if (m.length) throw new Error('Liste non prise en compte par OBC : ' + m.join(', ')); }
    try { if (typeof window.validateCreateFournisseur === 'function') window.validateCreateFournisseur(); } catch (er) { /* ignoré */ }
    { const bs = q('#btnCreateFournisseur'); if (bs && bs.disabled) { const v = champsFournisseurVides(); throw new Error('« Enregistrer » reste grisé dans OBC. ' + (v.length ? 'Champs vides : ' + v.join(', ') + '. Remplis-les à la main, puis « Continuer ».' : 'Aucun champ obligatoire vide détecté : retape une lettre dans « Dénomination sociale » pour relancer le contrôle d\'OBC, puis « Continuer ».')); } }
    e.note = 'Gros traitant ' + g.nom + ' (' + g.code + ') — type GROS TRAITANT. Ville et adresse mises à « ABIDJAN », téléphone et mobile à 0000000000 par défaut (champs obligatoires) : corrige-les si besoin avant d\'enregistrer.'; return 'rempli';
  }
  async function etapeCompteTiers(e) {
    const c = e.lot.cooperative, ccc = String(c.ccc || '').trim().toUpperCase(), sigle = String(c.sigle || c.nom_complet || '').trim();
    if (!ccc) { e.erreur = 'La coopérative n\'a pas de code CCC dans ORIGEN : renseigne-le dans sa fiche, puis recopie le lot (« Saisir dans OBC »).'; return 'stop'; }
    const ex = await trouverCompteTiers(ccc);
    if (ex) { e.ids.compte_tiers = ccc; e.fait[3] = 'déjà dans OBC : ' + (ex.Text || ccc); journal(e, 'Compte tiers trouvé : ' + (ex.Text || ccc)); return 'suivant'; }
    if (e.statut === 'attente_enregistrement' || e.statut === 'verifier') return 'attendre';
    const r = await creerCompteTiers(e, 3, ccc, sigle); if (r !== 'rempli') return r;
    e.note = 'Compte tiers ' + ccc + ' — ' + sigle + ' (classe 4, Fournisseur, compte général ' + COMPTE_GENERAL + ').'; return 'rempli';
  }
  async function etapeCooperative(e) {
    const lot = e.lot;
    if (!e.ids.fournisseur_id) { const r = await trouverFournisseur(lot); if (r) { e.ids.fournisseur_id = r.id; e.ids.fournisseur_nom = r.code; let gtF = ''; try { const t = await traitantDeFiche(r.id); gtF = ' — gros traitant de la fiche : ' + (t.choisi || 'aucun'); } catch (er) { /* ignoré */ } e.fait[4] = 'déjà dans OBC : ' + r.code + gtF; journal(e, 'Coopérative trouvée : ' + r.code + ' (id ' + r.id + ')' + gtF); return 'suivant'; } }
    else return 'suivant';
    if (e.statut === 'attente_enregistrement' || e.statut === 'verifier') return 'attendre';
    const plan = await getJson('/AppMethods1/LoadPlanComptableEntiteTiersFournisseurByEntiteId?EntiteId=' + ENTITE);
    const poste = plan.find((p) => String(p.Value || '').toUpperCase() === String(lot.cooperative.ccc).toUpperCase());
    if (!poste) { e.erreur = 'Le poste comptable « ' + lot.cooperative.ccc + ' – ' + lot.cooperative.sigle + ' » n\'existe pas dans le plan comptable d\'OBC : crée-le d\'abord, puis « Continuer ».'; return 'stop'; }
    const f = await ouvrirFormulaire(4); if (!f) return 'navigation';
    const c = lot.cooperative;
    setEntite(q('#txtid_entiteAdd'));
    const nomFiche = c.sigle + (lot._fiche_suffixe ? ' ' + lot._fiche_suffixe : ''); // 2e fiche pour un autre gros traitant : « SIGLE TRAITANT »
    setInput(q('#txtnom_fournisseurAdd'), nomFiche); setInput(q('#txtcode_fournisseurAdd'), nomFiche); // modèle CAEZ COOP-CA : dénomination = code = sigle
    setSelect(q('#txtmode_reglement_fournisseurAdd'), '2'); setSelect(q('#txtsecteur_fournisseurAdd'), '1');
    // Coopérative créée depuis SAIGIC (fiche vide dans ORIGEN) : ville = localité du producteur, à défaut le département d'origine du connaissement ; adresse géographique = ville.
    const villeC = String(c.ville || (lot.producteur && lot.producteur.localite) || (lot.connaissement && lot.connaissement.origine) || 'ABIDJAN').toUpperCase();
    setInput(q('#txtville_fournisseurAdd'), villeC); // modèle : ni DFE, ni RCCM, ni téléphone/e-mail du fournisseur
    setInput(q('#txtadresse_postale_fournisseurAdd'), c.adresse_postale || ('BP ' + villeC)); setInput(q('#txtadresse_geographique_fournisseurAdd'), c.siege || villeC);
    setRadio('txttype_fournisseur_agroAdd2'); setInput(q('#txtnumero_agrement_ccc_fournisseur_agroAdd'), c.ccc); // code CCC demandé en plus du modèle
    // OBC n'active « Enregistrer » que si Téléphone ET Mobile (section Contacts) sont renseignés : téléphone de la coopérative, à défaut celui de l'interlocuteur, à défaut 10 zéros (règle de Nabi).
    const telCoop = c.telephone || c.interlocuteur_tel || '0000000000';
    setInput(q('#txttelephone_fournisseurAdd'), telCoop); setInput(q('#txtmobile_fournisseurAdd'), telCoop);
    // Interlocuteur : celui d'ORIGEN ; coopérative sans interlocuteur et rattachée à BOBBY VO : BOBBY VO lui-même (règle de Nabi).
    const gtC = grosTraitantCible(lot), interNom = c.interlocuteur_nom || (gtC && gtC.cle === 'BOBBY VO' ? 'BOBBY VO' : '');
    setInput(q('#txtnom_prenom_interlocuteurAdd0'), interNom); setInput(q('#txtnum_telephone2_interlocuteurAdd0'), c.interlocuteur_tel || (interNom ? telCoop : '')); setInput(q('#txtemail_interlocuteurAdd0'), c.email); // modèle : téléphone dans « Téléphone 2 » de l'interlocuteur
    // Gros traitant rattaché, poste comptable et type de prestation : réglés EN DERNIER, après tous les champs ci-dessus (nom, ville,
    // adresse, téléphone, mobile, interlocuteur). OBC efface ces listes à chaque champ rempli plus haut ; les régler plus tôt (comme
    // avant la 0.4.58) revenait à les faire écraser puis les rattraper après coup dans reappliquer — ce qui ne suffisait plus
    // (24/11/2026 : échec persistant sur SC120484-2026-2-26 malgré la patience de la 0.4.57). Les régler une fois tous les autres
    // champs posés laisse moins de choses, après eux, susceptibles de les effacer encore.
    // Gros traitant rattaché : le traitant du site de déchargement du lot dans ORIGEN (Awahus, Sitapa, M Bobby Vo, Coops Touton, Coops Sucden ; « Coops Ecorigine » = coopératives en propre, aucun gros traitant),
    // retrouvé par son nom dans la liste des gros traitants d'OBC. Aucun rattachement n'est inventé : sans correspondance, la liste reste vide.
    e.note = ''; let traitantNote = '';
    { const sel = q('#txtid_fournisseur_agro_gros_traitantAdd'); const gt = grosTraitantCible(lot); const cands = (gt ? [gt.nom] : []).concat(c.gros_traitants || []).map((x) => String(x || '').trim()).filter(Boolean);
      if (coopEnPropre(lot)) { traitantNote = ' Coopérative en propre (ECORIGINE) : pas de gros traitant rattaché.'; journal(e, 'Coopérative en propre : aucun gros traitant'); }
      else if (sel && cands.length) {
        await attendreOption(sel, /./).catch(() => null);
        const opts = [...sel.options].filter((o) => o.value !== '');
        let choisi = null, cand = '';
        for (const x of cands) { const cn = N(x); if (cn.length < 3) continue; choisi = opts.find((o) => N(o.text) === cn) || opts.find((o) => { const on = N(o.text); return on.length >= 3 && (cn.includes(on) || on.includes(cn)); }); if (choisi) { cand = x; break; } }
        if (choisi) { setSelect(sel, choisi.value); traitantNote = ' Gros traitant rattaché : ' + choisi.text.trim() + ' (ORIGEN : ' + cand + ').'; journal(e, 'Gros traitant rattaché : ' + choisi.text.trim()); }
        else { traitantNote = ' ⚠ Gros traitant : « ' + cands.join(' / ') + ' » (ORIGEN) ne correspond à aucun gros traitant d\'OBC (' + opts.map((o) => o.text.trim()).join(', ') + ') : choisis-le toi-même dans « Gros traitant rattaché » avant d\'enregistrer si nécessaire.'; journal(e, 'Gros traitant : aucune correspondance pour ' + cands.join(' / ')); }
      } }
    await attendreOption(q('#txtnumero_poste_comptableAdd0'), new RegExp('^' + poste.Value + '\\b'));
    if (!setSelect(q('#txtnumero_poste_comptableAdd0'), poste.Value)) throw new Error('Poste comptable non sélectionnable');
    setSelect(q('#txttype_prestation_achatAdd0'), '1');
    { let m = await reappliquer(f);
      // 2e méthode : OBC se renvoie parfois la réinitialisation entre « gros traitant rattaché » et « poste comptable » (cas SOCAL, 03/12/2026). On pose alors le poste, on attend, puis le gros traitant EN DERNIER.
      if (m.length) {
        journal(e, 'Listes non retenues (' + m.join(', ') + ') : 2e méthode, gros traitant réglé après le poste comptable');
        const selG = q('#txtid_fournisseur_agro_gros_traitantAdd'), selP = q('#txtnumero_poste_comptableAdd0');
        for (let t = 0; t < 4 && m.length; t++) {
          if (selP) { await attendreOption(selP, new RegExp('^' + poste.Value + '\\b')).catch(() => null); setSelect(selP, poste.Value); }
          await dormir(2500 + t * 700);
          if (selG && selG.dataset.origenVal) { await attendre(() => [...selG.options].some((o) => o.value === selG.dataset.origenVal), 9000, 300); setSelect(selG, selG.dataset.origenVal); }
          await dormir(3000 + t * 700);
          m = [...f.querySelectorAll('select[data-origen-val]')].filter((el) => el.value !== el.dataset.origenVal).map((el) => el.id);
        }
      }
      if (m.length) throw new Error('Liste non prise en compte par OBC : ' + m.join(', '));
    }
    try { if (typeof window.validateCreateFournisseur === 'function') window.validateCreateFournisseur(); } catch (er) { /* ignoré */ }
    { const bs = q('#btnCreateFournisseur'); if (bs && bs.disabled) { const v = champsFournisseurVides(); throw new Error('« Enregistrer » reste grisé dans OBC. ' + (v.length ? 'Champs vides : ' + v.join(', ') + '. Remplis-les à la main, puis « Continuer ».' : 'Aucun champ obligatoire vide détecté : retape une lettre dans « Dénomination sociale » pour relancer le contrôle d\'OBC, puis « Continuer ».')); } }
    e.note = 'Coopérative ' + nomFiche + ' (' + c.ccc + ').' + (lot._fiche_suffixe ? ' Fiche supplémentaire : la coopérative a déjà une fiche rattachée à un autre gros traitant, celle-ci est rattachée à ' + lot._fiche_suffixe + '.' : '') + traitantNote; return 'rempli';
  }
  async function etapeTransporteur(e) {
    const lot = e.lot;
    if (e.ids.transporteur_nom) return 'suivant';
    if (!lot.transporteur.nom) { e.fait[5] = 'pas de transporteur sur le connaissement'; journal(e, 'Transporteur absent du lot : étape sautée'); return 'suivant'; }
    const rows = await listerTransporteurs(motTransporteur(lot.transporteur.nom));
    const ch = choisirTransporteur(lot, rows);
    if (ch.existant) { e.ids.transporteur_nom = ch.existant.nom; e.fait[5] = 'déjà dans OBC : ' + ch.existant.nom; journal(e, 'Transporteur trouvé : ' + ch.existant.nom + ' (' + ch.existant.veh + ' / ' + ch.existant.rem + ')'); return 'suivant'; }
    if (e.statut === 'attente_enregistrement' || e.statut === 'verifier') return 'attendre';
    e.ids.transporteur_nouveau = ch.nouveauNom;
    const f = await ouvrirFormulaire(5); if (!f) return 'navigation';
    setEntite(q('#txtid_entiteAdd'));
    setInput(q('#txttransporteur_nomAdd'), ch.nouveauNom); setInput(q('#txttransporteur_codeAdd'), ch.nouveauNom);
    setInput(q('#txttransporteur_immatriculation_vehiculeAdd'), lot.transporteur.immat_vehicule); setInput(q('#txttransporteur_immatriculation_remorqueAdd'), lot.transporteur.immat_remorque);
    setInput(q('#txttransporteur_nom_chauffeurAdd'), lot.transporteur.chauffeur);
    e.note = 'Transporteur « ' + ch.nouveauNom + ' »' + (ch.nouveauNom !== lot.transporteur.nom.trim() ? ' (nouveau camion pour un transporteur déjà connu).' : '.'); return 'rempli';
  }
  // 0.4.82 : Nabi signale que le code de la parcelle (P001) ne s'enregistre pas : les parcelles des producteurs sortent d'OBC sans code (« - CACAO »), et l'étape brousse ne trouve alors aucune parcelle utilisable.
  // Noah (1) remet les 4 cases de la parcelle APRÈS que les listes d'OBC se sont stabilisées (OBC peut les vider quand il recharge une liste) et vérifie qu'elles tiennent, (2) après l'enregistrement, relit la parcelle du producteur créé et s'arrête avec un message clair si le code n'a pas été gardé.
  async function parcellesCodees(prodId) {
    const rep = await getJson('/AppMethods1/LoadAgroParcellesByCommoditeEtProducteurId?CommoditeId=2&ProducteurId=' + encodeURIComponent(prodId));
    return (Array.isArray(rep) ? rep : []).filter((x) => x && x.Value !== '' && x.Value != null && x.Text && !/^\s*-/.test(x.Text));
  }
  // 0.4.89 : un producteur DÉJÀ dans OBC dont la parcelle n'a pas de code (« - CACAO ») bloque le connaissement brousse (6 camions au 14/12). Noah ne s'arrête plus : il ouvre la page « Modifier » de ce producteur
  // dans une fenêtre cachée (même site, mêmes scripts qu'à la main), écrit P001 (P002… s'il y a plusieurs lignes) dans « Code parcelle », clique « Enregistrer », puis RELIT les parcelles du producteur pour vérifier que le code est gardé.
  async function reparerCodeParcelle(e, prodId) {
    if (!prodId) return false;
    journal(e, 'Producteur ' + prodId + ' : parcelle sans code dans OBC → Noah écrit le code par la page Modifier du producteur');
    const fr = document.createElement('iframe'); fr.style.cssText = 'position:fixed;left:-9999px;top:0;width:1300px;height:900px;border:0;opacity:0'; fr.src = '/AgroAchatProducteur/Edit/' + encodeURIComponent(prodId); document.body.appendChild(fr);
    try {
      await new Promise((res) => { fr.onload = res; setTimeout(res, 20000); });
      const doc = await attendre(() => { try { const d = fr.contentDocument; return d && d.getElementById('txtproducteur_parcelle_codeEdit0') && d.getElementById('btnEditAgroAchatProducteur') ? d : null; } catch (er) { return null; } }, 25000, 400);
      if (!doc) { journal(e, 'Page Modifier du producteur ' + prodId + ' illisible (session expirée ?)'); return false; }
      await dormir(2500);   // listes d'OBC stabilisées avant d'écrire
      const lignes = [...doc.querySelectorAll('[id^="txtproducteur_parcelle_codeEdit"]')];
      let n = 0;
      for (let i = 0; i < 3; i++) {   // OBC peut vider une case quand il recharge une liste : on remet et on vérifie
        n = 0;
        lignes.forEach((c, k) => { if (String(c.value).trim() === '') { setInput(c, 'P' + String(k + 1).padStart(3, '0')); n++; } });
        await dormir(1200);
        if (lignes.every((c) => String(c.value).trim() !== '')) break;
      }
      if (lignes.some((c) => String(c.value).trim() === '')) { journal(e, 'OBC efface le code de parcelle du formulaire Modifier : réparation impossible'); return false; }
      if (!n) { journal(e, 'Le formulaire Modifier montre déjà un code : rien à écrire'); }
      doc.getElementById('btnEditAgroAchatProducteur').click();
      journal(e, 'Producteur ' + prodId + ' : « Enregistrer » cliqué, vérification dans OBC');
      for (let i = 0; i < 12; i++) {
        await dormir(2500);
        try { if ((await parcellesCodees(prodId)).length) { journal(e, 'Producteur ' + prodId + ' : code de parcelle enregistré (' + (await parcellesCodees(prodId)).map((x) => x.Text).join(', ') + ')'); return true; } } catch (er) { /* nouvel essai */ }
        let msg = ''; try { msg = (doc.body.innerText || '').match(/[^.\n]*(erreur|refus|invalide|obligatoire|existe déjà)[^.\n]*/i); msg = msg ? msg[0].trim().slice(0, 120) : ''; } catch (er) { /* fenêtre rechargée */ }
        if (msg && i >= 3) { journal(e, 'OBC répond : ' + msg); }
      }
      journal(e, 'Producteur ' + prodId + ' : OBC n\'a pas gardé le code de parcelle après « Enregistrer »');
      return false;
    } catch (er) { journal(e, 'Réparation du code de parcelle impossible : ' + String(er && er.message || er).slice(0, 100)); return false; }
    finally { try { fr.remove(); } catch (er) { /* déjà retirée */ } }
  }
  async function fixerParcelleProducteur() {
    const VAL = [['#txtproducteur_parcelle_codeAdd0', 'P001'], ['#txtparcelle_superficie_totaleAdd0', '1'], ['#txtparcelle_superficie_commoditeAdd0', '1'], ['#txtparcelle_production_potentielleAdd0', '1000']];
    for (let i = 0; i < 4; i++) {
      let bouge = false;
      const cm = q('#txtcommodite_idAdd0'); if (cm && cm.value !== '2') { setSelect(cm, '2'); bouge = true; await dormir(1200); }
      for (const [id, v] of VAL) { const el = q(id); if (el && String(el.value).trim() !== v) { setInput(el, v); bouge = true; await dormir(300); } }
      await dormir(1200);
      if (!bouge) { await dormir(1500); if (VAL.every(([id, v]) => { const el = q(id); return !el || String(el.value).trim() === v; })) return true; }
    }
    return VAL.every(([id, v]) => { const el = q(id); return !el || String(el.value).trim() === v; });
  }
  async function etapeProducteur(e) {
    const lot = e.lot;
    // 1) page Historique des producteurs filtrée sur la coopérative ; 2) en secours, la liste qu'OBC utilise dans ses formulaires
    // Le filtre d'OBC ne prend qu'un mot : on cherche sur le premier mot du nom (puis sur le n° CCC), et on vérifie la colonne Coopérative.
    const nomCoop = e.ids.fournisseur_nom || lot.cooperative.sigle;
    const motsCle = [...new Set([N(nomCoop).split(' ').find((m) => m.length >= 3) || N(nomCoop).split(' ')[0], String(lot.cooperative.ccc || '').toUpperCase()].filter(Boolean))];
    // 1) la liste légère d'OBC (producteurs de cette coopérative, quelques ko) ; 2) en secours seulement, la grosse page Historique (200 lignes, lente)
    if (e.ids.fournisseur_id) {
      let liste = []; try { liste = await getJson('/AppMethods1/LoadAgroProducteursByFournisseurId2?FournisseurId=' + e.ids.fournisseur_id); } catch (err) { liste = []; }
      const prods = liste.filter((p) => jsonVal(p) !== '' && jsonTxt(p) !== '');
      if (prods.length) { const nomL = N((lot.producteur.nom || '') + ' ' + (lot.producteur.prenoms || '')); const choisi = prods.find((p) => N(jsonTxt(p)).startsWith(nomL)) || prods[0]; e.ids.producteur_id = jsonVal(choisi); e.fait[6] = 'déjà dans OBC : ' + jsonTxt(choisi); journal(e, 'Producteur trouvé : ' + jsonTxt(choisi));
        if (e.producteurCree) { let ok = []; try { ok = await parcellesCodees(jsonVal(choisi)); } catch (er) { journal(e, 'Parcelles du producteur créé illisibles : ' + String(er && er.message || er).slice(0, 80)); ok = null; }
          if (ok && !ok.length) throw new Error('Le producteur ' + jsonTxt(choisi) + ' est enregistré dans OBC, mais OBC n\u2019a PAS gardé le code de sa parcelle (P001) : sa parcelle sort sans code. Noah ne peut pas saisir le connaissement tant qu\u2019une parcelle n\u2019a pas de code.');
          if (ok) journal(e, 'Parcelle du producteur créé vérifiée dans OBC : ' + ok.map((x) => x.Text).join(', ')); }
        return 'suivant'; }
    }
    let lignesP = [];
    for (const mot of motsCle) { const docP = await getHtml('/AgroAchatProducteur/Index?filter=' + encodeURIComponent(mot) + '&pageSize=200'); lignesP = lignesTable(docP).filter((l) => N(l.c[2]) === N(nomCoop)); if (lignesP.length) break; }
    if (lignesP.length) { const nomP = lignesP[0].c.slice(3, 5).join(' ').trim(); e.fait[6] = 'déjà dans OBC : ' + nomP; journal(e, 'Producteur trouvé : ' + nomP); return 'suivant'; }
    if (e.statut === 'attente_enregistrement' || e.statut === 'verifier') return 'attendre';
    const f = await ouvrirFormulaire(6); if (!f) return 'navigation';
    const p = lot.producteur;
    setEntite(q('#txtid_entiteAdd'));
    setInput(q('#txtproducteur_nomAdd'), p.nom); setInput(q('#txtproducteur_prenomsAdd'), p.prenoms);
    // 2e fiche d'une coopérative (un autre gros traitant, ex. « JATROPHAR COOP CA SITAPA ») : OBC refuse deux producteurs au même matricule coopérative ou régulateur → on ajoute le suffixe de la fiche (« SC070498 SITAPA »).
    const nomFiche = String(e.ids.fournisseur_nom || ''), sigC = String(lot.cooperative.sigle || '');
    const suff = sigC && N(nomFiche).startsWith(N(sigC) + ' ') ? nomFiche.slice(sigC.length).trim() : '';
    const avecSuff = (v) => (v && suff ? v + ' ' + suff : v);
    setInput(q('#txtproducteur_matricule_cooperativeAdd'), avecSuff(p.code || lot.cooperative.ccc || '')); setInput(q('#txtproducteur_matricule_regulateurAdd'), avecSuff(p.matricule_ccc || lot.cooperative.ccc || ''));
    setRadio('txtproducteur_typeAdd1'); setRadio('txtproducteur_genreAdd1');
    setInput(q('#txtproducteur_localiteAdd'), p.localite);
    await listeStable(q('#txtid_fournisseurAdd'));
    if (!setSelect(q('#txtid_fournisseurAdd'), e.ids.fournisseur_id)) throw new Error('Coopérative (id ' + e.ids.fournisseur_id + ') introuvable dans la liste du producteur');
    setInput(q('#txtproducteur_date_adhesionAdd'), isoDate(lot.connaissement.date));
    // Commodité de la parcelle : comme les autres listes d'OBC, elle ne porte ses options qu'une fois chargée.
    // La fixer tout de suite échouait silencieusement si la liste n'était pas encore prête (OBC refusait ensuite l'enregistrement : « Veuillez sélectionner une commodité »).
    { const cmP = q('#txtcommodite_idAdd0'); if (cmP) { await listeStable(cmP); if (!setSelect(cmP, '2')) { await attendre(() => [...cmP.options].some((o) => o.value === '2'), 5000, 300); setSelect(cmP, '2'); } } }
    setInput(q('#txtproducteur_parcelle_codeAdd0'), 'P001');
    setInput(q('#txtparcelle_superficie_totaleAdd0'), '1'); setInput(q('#txtparcelle_superficie_commoditeAdd0'), '1'); setInput(q('#txtparcelle_production_potentielleAdd0'), '1000');
    const manques = await reappliquer(f); if (manques.length) throw new Error('Liste non prise en compte par OBC : ' + manques.join(', '));
    if (!(await fixerParcelleProducteur())) throw new Error('OBC efface les cases de la parcelle du producteur (code P001, superficies, production) : code lu « ' + ((q('#txtproducteur_parcelle_codeAdd0') || {}).value || '') + ' » au lieu de P001. Rien n\u2019est enregistré.');
    e.producteurCree = true; ecrireEtat(e);
    e.note = 'Producteur ' + p.nom + ' ' + p.prenoms + (p.pca ? ' (PCA de la coopérative).' : p.chauffeur ? ' (PCA non renseigné : nom du chauffeur).' : p.fictif ? ' (nom neutre : ni PCA ni producteur dans ORIGEN).' : '.'); return 'rempli';
  }
  // Existence : les pages « Historique » d'OBC acceptent un filtre exact dans l'adresse ; la colonne 4 porte le numéro.
  // Depuis nov. 2026, la liste des bordereaux d'OBC répond « HTTP 500 » quand AUCUNE ligne ne correspond au filtre (au lieu d'une liste vide). On ne peut donc plus lire « 500 = la ligne existe mais fait planter la liste » :
  // on sonde la page avec un filtre qui ne renvoie rien ; si elle répond 500 aussi, un 500 veut dire « aucun résultat ».
  const _sonde500 = {};
  async function pageRepond500SurVide(page) {
    if (page in _sonde500) return _sonde500[page];
    let r = false; try { await getHtml(page + '?filter=ZZ-ORIGEN-AUCUN&pageSize=10'); } catch (err) { r = /HTTP 500/.test(String(err && err.message)); }
    _sonde500[page] = r; return r;
  }
  async function existeDans(page, filtre, colonne, valeur) { if (!filtre) return null; let doc; try { doc = await getHtml(page + '?filter=' + encodeURIComponent(filtre) + '&pageSize=30'); } catch (err) { if (/HTTP 500/.test(String(err && err.message))) { if (await pageRepond500SurVide(page)) return null; return { c: [], illisible: true }; } throw err; /* OBC plante à l'affichage d'une ligne : elle est donc bien enregistrée */ } return lignesTable(doc).find((l) => N(l.c[colonne]) === N(valeur)) || null; }
  const existeBrousse = (e) => existeDans('/AgroAchatConnaissementBrousse/Index', e.lot.connaissement.numero, 4, e.lot.connaissement.numero);
  const existeUsine = (e) => existeDans('/AgroAchatConnaissementUsine/Index', e.lot.connaissement.numero, 4, e.lot.connaissement.numero);
  const existePesee = (e) => existeDans('/AgroAchatPeseeBrousse/Index', e.lot.pesee.code, 4, e.lot.pesee.code);
  // Le filtre du bordereau ne porte que sur son propre numéro : on filtre sur le n° CCC (préfixe) et on vérifie la colonne du connaissement.
  // Depuis nov. 2026 la liste des bordereaux n'affiche plus le connaissement (« -- ») : on cherche d'abord par le N°BR (colonne 4), puis, à défaut, par le connaissement (colonne 8).
  const existeBordereau = async (e) => { const num = e.lot.bordereau && e.lot.bordereau.numero; if (num) { const r = await existeDans('/AgroAchatBordereauReception/Index', num, 4, num); if (r) return r; } return existeDans('/AgroAchatBordereauReception/Index', String(e.lot.connaissement.numero || '').split('-')[0], 8, e.lot.connaissement.numero); };

  // Ligne modèle : si la coopérative a déjà un connaissement brousse dans OBC, on regarde sa ligne de détail la plus récente
  // pour reprendre le même producteur et la même parcelle (le reste de la ligne est propre à la livraison en cours).
  async function ligneModele(e) {
    try {
      if (!e.ids.fournisseur_id) return null;
      const doc = await getHtml('/AgroAchatConnaissementBrousse/Index?id_entite=' + ENTITE + '&campagne_id=&id_fournisseur=' + encodeURIComponent(e.ids.fournisseur_id) + '&commodite_id=&type_commodite_id=&certification_id=&date_debut_operation=&date_fin_operation=&filter=&pageSize=100');
      const l = lignesTable(doc).find((x) => N(x.c[4]) !== N(e.lot.connaissement.numero) && x.tr.querySelector('a[href*="/Edit/"]'));
      if (!l) return null;
      const ed = await getHtml(l.tr.querySelector('a[href*="/Edit/"]').getAttribute('href'));
      const val = (id) => { const el = ed.getElementById(id); if (!el) return ''; if (el.tagName === 'SELECT') { const o = el.querySelector('option[selected]') || el.options[el.selectedIndex]; return o ? o.value : ''; } return el.value || ''; };
      const m = { numero: l.c[4], producteur: val('txtproducteur_idEdit0'), parcelle: val('txtproducteur_parcelle_idEdit0'), recu: val('txtnumero_recu_achatAdd0') || val('txtnumero_recu_achatEdit0'), sacs: val('txtlivraison_nb_sacsEdit0'), poids: val('txtlivraison_poids_netEdit0') };
      return m.producteur && m.poids ? m : null;
    } catch (err) { return null; }
  }
  async function etapeBrousse(e) {
    const lot = e.lot;
    { const [u, p, b] = await Promise.all([existeUsine(e), existePesee(e), existeBrousse(e)]);
      // Garde-fou : un connaissement sans parcelle fait planter toute la liste d'OBC. On le contrôle dès qu'il est enregistré.
      if (b && b.illisible) throw new Error('OBC plante en affichant ce connaissement : il a sûrement une parcelle vide. Ouvre-le dans OBC (Connaissement brousse > Modifier), choisis la parcelle de la ligne, enregistre, puis « Continuer ».');
      if (b && b.tr) { const a = b.tr.querySelector('a[href*="/Edit/"]'); if (a) { const ed = await getHtml(a.getAttribute('href'));
        const vv = (id) => { const el = ed.getElementById(id); return el ? Number(String(el.value || '').replace(',', '.')) : 1; };
        if (!(vv('txtlivraison_montantEdit0') > 0) || !(vv('txtconnaissement_brousse_montantEdit') > 0) || !(vv('txtconnaissement_brousse_nb_sacsEdit') > 0) || !(vv('txtconnaissement_brousse_poids_netEdit') > 0)) throw new Error('Le connaissement ' + e.lot.connaissement.numero + ' est enregistré avec un montant ou des totaux vides/à 0 : OBC va planter sur sa liste. Ouvre-le (Modifier), retape le prix unitaire de la ligne pour qu\'OBC recalcule, enregistre, puis « Continuer ».');
        /* OBC n'affiche plus la parcelle choisie sur la page de modification (liste réduite à « -Code parcelle- ») : on ne conclut « sans parcelle » que si la liste est lisible ; sinon le test fiable est « la liste d'OBC s'affiche » (b.illisible ci-dessus) */ const sp = ed.getElementById('txtproducteur_parcelle_idEdit0'); const o = sp && (sp.querySelector('option[selected]') || sp.options[sp.selectedIndex]); if (sp && sp.options.length > 1 && (!o || !o.value)) throw new Error('Le connaissement ' + e.lot.connaissement.numero + ' est enregistré SANS parcelle : OBC va planter sur sa liste. Ouvre-le (Modifier), choisis la parcelle de la ligne, enregistre, puis « Continuer ».'); } }
      journal(e, 'Connaissement brousse : contrôle d\'existence fait (usine ' + (u ? 'oui' : 'non') + ', pesée ' + (p ? 'oui' : 'non') + ', brousse ' + (b ? 'oui' : 'non') + ')');
      if (u || p || b) { e.fait[7] = 'déjà dans OBC'; journal(e, 'Connaissement brousse déjà saisi'); return 'suivant'; } }
    if (e.statut === 'attente_enregistrement' || e.statut === 'verifier') return 'attendre';
    journal(e, 'Connaissement brousse : ouverture du formulaire (page ' + location.pathname + ')');
    const f = await ouvrirFormulaire(7); if (!f) { journal(e, 'Connaissement brousse : changement de page demandé'); return 'navigation'; }
    const c = lot.connaissement;
    fixerCampagne(e);
    await listeStable(q('#txtid_fournisseurAdd')); await listeStable(q('#txttype_commodite_idAdd'));
    await setSelectTexte(q('#txtcommodite_idAdd'), /^CACAO/i, 'Commodité');
    await setSelectTexte(q('#txttype_commodite_idAdd'), new RegExp('^' + c.type_commodite, 'i'), 'Type commodité');
    if (c.certification) await setSelectTexte(q('#txtcertification_idAdd'), new RegExp('^' + c.certification, 'i'), 'Certification');
    setInput(q('#txtconnaissement_brousse_numeroAdd'), c.numero); setInput(q('#txtconnaissement_brousse_dateAdd'), isoDate(c.date));
    if (!setSelect(q('#txtid_fournisseurAdd'), e.ids.fournisseur_id)) throw new Error('Coopérative (id ' + e.ids.fournisseur_id + ') absente de la liste Fournisseur du connaissement');
    await listeStable(q('#txtproducteur_idAdd0'));
    const prod = await attendreOption(q('#txtproducteur_idAdd0'), /./); if (!prod) throw new Error('Aucun producteur proposé pour cette coopérative');
    const modele = await ligneModele(e);
    const prodModele = modele && [...q('#txtproducteur_idAdd0').options].find((o) => o.value === modele.producteur);
    // OBC plante à l'affichage de la liste des connaissements si la parcelle n'a pas de code (libellé « - CACAO ») :
    // on retient le premier producteur (modèle, étape 3, puis les autres) dont une parcelle porte un code.
    const selProd = q('#txtproducteur_idAdd0'), selParc = q('#txtproducteur_parcelle_idAdd0');
    const candidats = [...new Set([prodModele && prodModele.value, e.ids.producteur_id && String(e.ids.producteur_id), prod.value].concat([...selProd.options].map((o) => o.value)).filter(Boolean))].filter((v) => [...selProd.options].some((o) => o.value === v)).slice(0, 8);
    let prodRetenu = null, parcRetenue = null;
    const chercherProducteur = async () => { for (const v of candidats) {
      setSelect(selProd, v); await dormir(1500);
      let ok = await attendre(() => [...selParc.options].find((o) => o.value !== '' && !/^\s*-/.test(o.text)), 8000, 300);
      if (!ok) {
        // La liste en cascade d'OBC ne s'est pas remplie (lenteur, ou liste réinitialisée) : on interroge OBC directement, et on remplit la liste nous-mêmes.
        const cid = (q('#txtcommodite_idAdd') || {}).value || '2';
        journal(e, 'Parcelles du producteur ' + v + ' : liste restée vide (commodité ' + cid + ', ' + selParc.options.length + ' option) → interrogation directe d\'OBC');
        let rep = null; try { rep = await getJson('/AppMethods1/LoadAgroParcellesByCommoditeEtProducteurId?CommoditeId=' + encodeURIComponent(cid) + '&ProducteurId=' + encodeURIComponent(v)); } catch (er) { journal(e, 'Interrogation des parcelles impossible : ' + (er && er.message)); }
        const lst = (Array.isArray(rep) ? rep : ((rep && rep.parcellesProducteurData) || [])).filter((x) => x && x.Value !== '' && x.Value != null && x.Text && !/^\s*-/.test(x.Text));
        journal(e, 'OBC renvoie ' + lst.length + ' parcelle(s) pour ce producteur' + (lst.length ? ' : ' + lst.map((x) => x.Text).join(', ') : ''));
        if (lst.length) {
          selParc.innerHTML = ''; const o0 = document.createElement('option'); o0.value = ''; o0.textContent = '-Code parcelle-'; selParc.appendChild(o0);
          lst.forEach((x) => { const o = document.createElement('option'); o.value = String(x.Value); o.textContent = x.Text; selParc.appendChild(o); });
          rafraichirListes(f); ok = [...selParc.options].find((o) => o.value !== '');
        }
      }
      if (ok) { prodRetenu = v; parcRetenue = (modele && v === modele.producteur && [...selParc.options].find((o) => o.value === modele.parcelle && !/^\s*-/.test(o.text))) || ok; return; }
    } };
    await chercherProducteur();
    // 0.4.89 : aucun producteur n'a de parcelle codée → Noah écrit lui-même le code P001 sur le premier producteur (page Modifier d'OBC), puis cherche à nouveau.
    if (!prodRetenu) { const base = (prodModele && prodModele.value) || String(e.ids.producteur_id || '') || (candidats[0] || ''); if (await reparerCodeParcelle(e, base)) await chercherProducteur(); }
    if (!prodRetenu) throw new Error('Aucun producteur de cette coopérative n\'a de parcelle avec un code : OBC ne saurait pas afficher le connaissement. Ajoute une parcelle (ex. P001) à un producteur, puis « Continuer ».');
    setSelect(selParc, parcRetenue.value);
    e.ids.producteur_id = prodRetenu;
    const d = c.detail_arbitraire || {}, repris = !!prodModele && prodRetenu === prodModele.value;
    // Producteur et parcelle : repris à l'identique. Le reste de la ligne (date, reçu, sacs, poids) est propre à CETTE livraison.
    const sacsL = 1, poidsL = 20; // règle d'OBC (Nabi) : un seul producteur, qui livre 1 sac de 20 kg ; les vrais poids sont dans Données livraison / Pesée
    setInput(q('#txtdate_achatAdd0'), isoDate(d.date_achat || c.date)); setInput(q('#txtnumero_recu_achatAdd0'), d.numero_recu || '001');
    setInput(q('#txtlivraison_nb_sacsAdd0'), sacsL); setInput(q('#txtlivraison_poids_netAdd0'), poidsL); setInput(q('#txtlivraison_prix_unitaireAdd0'), num(c.prix_bord_champ));
    if (repris) journal(e, 'Producteur et parcelle repris de ' + modele.numero + ' ; sacs et poids de cette livraison (' + sacsL + ' sacs, ' + poidsL + ' kg)');
    { const m = await reappliquer(f); if (m.length) throw new Error('Liste non prise en compte par OBC : ' + m.join(', ')); }
    // Montant de la ligne et totaux d'en-tête : OBC les calcule en quittant les champs, mais pas toujours. Vides ou à 0, ils font planter la liste d'OBC : on les force.
    { const pu = num(c.prix_bord_champ), mt = Math.round(Number(poidsL) * Number(pu)), vide = (el) => !el || !(Number(String(el.value).replace(',', '.')) > 0);
      const ligne = q('#txtlivraison_montantAdd0'), hs = q('#txtconnaissement_brousse_nb_sacsAdd'), hp = q('#txtconnaissement_brousse_poids_netAdd'), hm = q('#txtconnaissement_brousse_montantAdd');
      await dormir(600);
      if (vide(ligne)) setInput(ligne, mt); if (vide(hs)) setInput(hs, sacsL); if (vide(hp)) setInput(hp, poidsL); if (vide(hm)) setInput(hm, mt);
      if (mt > 0 && [ligne, hs, hp, hm].some((el) => el && vide(el))) throw new Error('OBC n\'a pas calculé le montant ou les totaux du connaissement (sacs, poids, montant) : ne pas enregistrer. Vérifie les cases à la main.'); }
    e.note = 'Connaissement ' + c.numero + ' (' + c.type_commodite + (c.certification ? ' ' + c.certification : '') + '), prix bord champ ' + c.prix_bord_champ + '.'; return 'rempli';
  }
  // Création d'une origine dans OBC (Agro › Paramétrage › Origine › Nouvelle origine) : ENTITE = ECORIGINE, LIBELLE ORIGINE = CODE = nom de la localité, PRIX UNITAIRE TKM = TKM du connaissement.
  const visible = (el) => !!el && (el.offsetParent !== null || getComputedStyle(el).display !== 'none') && getComputedStyle(el).visibility !== 'hidden';
  const modalOuverte = () => [...document.querySelectorAll('.modal')].filter((m) => getComputedStyle(m).display !== 'none' && m.querySelector('input:not([type=hidden]), select')).pop() || null;
  function champParLibelle(modal, re) {
    const lab = [...modal.querySelectorAll('label, .control-label')].find((l) => re.test(N(l.textContent)));
    if (!lab) return null;
    const direct = lab.htmlFor && modal.querySelector('#' + CSS.escape(lab.htmlFor)); if (direct) return direct;
    let n = lab.parentElement; for (let k = 0; k < 3 && n; k++, n = n.parentElement) { const c = n.querySelector('input:not([type=hidden]):not([type=search]), select, textarea'); if (c) return c; }
    return null;
  }
  // Champs du formulaire « Nouvelle origine » : par libellé, sinon dans l'ordre (entité, libellé, code, TKM).
  function champsOrigine(modal) {
    const sels = [...modal.querySelectorAll('select')];
    const txt = [...modal.querySelectorAll('input')].filter((x) => !/hidden|search|checkbox|radio|button|submit/i.test(x.type) && !x.closest('.bootstrap-select'));
    return { ent: champParLibelle(modal, /^ENTITE/) || sels[0] || null, lib: champParLibelle(modal, /^LIBELLE/) || txt[0] || null, code: champParLibelle(modal, /^CODE$/) || txt[1] || null, prix: champParLibelle(modal, /PRIX UNITAIRE|TKM/) || txt[2] || null };
  }
  const memoOrigines = () => lireFile().origines || [];
  function memoriserOrigine(nom) { const f = lireFile(); f.origines = [...new Set((f.origines || []).concat([N(nom)]))]; ecrireFile(f); }
  // etapeRetour : 'suite' quand l'origine est faite en tout début de lot (on enchaîne sur l'étape 1) ; sinon retour à la page des données livraison.
  const memoUsines = () => lireFile().usines || [];
  function memoriserUsine(code) { const f = lireFile(); f.usines = [...new Set((f.usines || []).concat([String(code).toUpperCase()]))]; ecrireFile(f); }
  // Création d'un élément de référentiel OBC : 'origine' (entité, libellé, code, TKM) ou 'usine' (entité, libellé, code). L'élément est d'abord cherché dans la liste.
  // Création d'un élément de référentiel OBC sur sa page : 'origine' (entité, libellé = code, TKM) ou 'usine' (entité, libellé, code). Cherche d'abord dans la liste. Renvoie 'existe' ou 'cree'.
  async function creerElement(e, type, it) {
    const usine = type === 'usine', LIB = usine ? 'Nouvelle usine' : 'Nouvelle origine', LABEL = usine ? 'Usine' : 'Origine';
    const nom = it.nom, codeVal = it.code, tkm = it.tkm;
    const cle = usine ? codeVal : nom;
    const dansTable = () => [...document.querySelectorAll('table tbody td')].some((td) => N(td.textContent) === N(cle));
    await attendre(() => document.querySelector('table tbody tr') || /aucun|no data|pas de donn/i.test(document.body.innerText), 15000, 400); await dormir(1000);
    // La liste d'OBC est paginée : si le nom n'est pas sur la page affichée, on le cherche avec la zone de recherche de la liste.
    const existeRecherche = async () => {
      if (dansTable()) return true;
      const rech = [...document.querySelectorAll('input[type=search], .dataTables_filter input, input[placeholder*="echerche" i], input[name*="search" i], input[id*="search" i], input[id*="filter" i]')].find((x) => visible(x) && !x.closest('.modal') && !x.closest('#origen-obc'));
      if (!rech) return false;
      setInput(rech, cle); rech.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' })); rech.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', keyCode: 13 }));
      await attendre(() => dansTable(), 6000, 400); const ok = dansTable(); setInput(rech, ''); return ok;
    };
    if (await existeRecherche()) return 'existe';
    if (!modalOuverte()) {
      const lesBoutons = () => [...document.querySelectorAll('a, button')].filter((b) => visible(b) && !b.closest('#origen-obc') && !b.closest('.modal'));
      const trouve = () => { const cands = lesBoutons(); return cands.find((b) => new RegExp(usine ? 'Usine/(Create|Add)' : 'Origine/(Create|Add)', 'i').test(b.getAttribute('href') || '')) || cands.find((b) => /^(NOUVEAU|NOUVELLE|AJOUTER|CREER)\b/.test(N(b.textContent))) || cands.find((b) => /nouv|create|add/i.test(b.id)) || null; };
      // OBC affiche parfois l'écran en retard (seul le bandeau du haut est là) : on attend le bouton, puis on clique l'entrée du menu une fois.
      let btn = await attendre(trouve, 20000, 500);
      if (!btn) {
        const re = new RegExp('^' + N(LABEL) + 'S?$');
        const lien = [...document.querySelectorAll('a[href]')].find((x) => !x.closest('#origen-obc') && re.test(N(x.textContent)) && x.getAttribute('href') !== '#' && !/^javascript/i.test(x.getAttribute('href')) && !/Connaissement|Achat|Pesee/i.test(x.getAttribute('href')));
        if (lien) { journal(e, LABEL + ' : bouton absent, clic sur l\'entrée du menu « ' + (lien.textContent || '').trim().slice(0, 20) + ' »'); lien.click(); btn = await attendre(trouve, 20000, 500); }
      }
      if (!btn) throw new Error('Bouton « Nouveau » introuvable sur la page « ' + LABEL + ' » (adresse : ' + location.pathname + location.search + '). Boutons vus : ' + lesBoutons().map((b) => (b.textContent || '').trim().slice(0, 20)).filter(Boolean).slice(0, 15).join(' | '));
      journal(e, LABEL + ' : clic sur « ' + (btn.textContent || btn.id || '').trim().slice(0, 30) + ' »'); btn.click();
    }
    const modal = await attendre(() => modalOuverte(), 25000, 300);
    if (!modal) throw new Error('Le formulaire « ' + LIB + ' » ne s\'est pas ouvert (aucune fenêtre visible après le clic)');
    await attendre(() => { const c = champsOrigine(modal); return c.lib && c.code && (usine || c.prix); }, 8000, 300); await dormir(600);
    const { ent, lib, code, prix } = champsOrigine(modal);
    if (!lib || !code || (!usine && !prix)) throw new Error('Formulaire « ' + LIB + ' » : cases introuvables (libellé ' + !!lib + ', code ' + !!code + ', TKM ' + !!prix + '). Contenu : ' + modal.innerText.replace(/\s+/g, ' ').slice(0, 160));
    if (ent && ent.tagName === 'SELECT') { await setSelectTexte(ent, /^ECORIGINE/i, 'Entité'); await dormir(1500); }
    // OBC peut vider les cases après le choix de l'entité : on remplit, on attend, on revérifie (3 passes) avant d'enregistrer.
    const ok3 = () => lib.value === nom && code.value === codeVal && (usine || Number(String(prix.value).replace(',', '.')) === Number(tkm));
    for (let passe = 0; passe < 3 && !ok3(); passe++) { setInput(lib, nom); setInput(code, codeVal); if (prix) setInput(prix, tkm); await dormir(1200); }
    { const entTxt = ent && ent.tagName === 'SELECT' ? ((ent.options[ent.selectedIndex] || {}).text || '') : '(sans liste)';
      if (ent && ent.tagName === 'SELECT' && !/^ECORIGINE/i.test(entTxt)) throw new Error(LIB + ' : l\'entité n\'a pas pris ECORIGINE (« ' + entTxt + ' »), rien n\'est enregistré');
      if (!ok3()) throw new Error(LIB + ' : cases vidées par OBC (libellé « ' + lib.value + ' », code « ' + code.value + ' », TKM « ' + prix.value + ' »), rien n\'est enregistré');
      journal(e, LIB + ' : entité ' + entTxt + ', libellé ' + nom + ', code ' + codeVal + (usine ? '' : ', TKM ' + tkm)); }
    const auto = e.enFile && lireFile().auto !== false;
    const bt = () => [...modal.querySelectorAll('button, input[type=submit]')].find((b) => /enregistrer/i.test(b.textContent || b.value || ''));
    if (auto) {
      const b = await attendre(() => { const x = bt(); return x && !x.disabled ? x : null; }, 6000, 300);
      if (!b) throw new Error('Bouton « Enregistrer » de « ' + LIB + ' » inactif ou introuvable. ' + erreurVisible());
      journal(e, LABEL + ' « ' + nom + ' » : enregistrement automatique'); b.click(); confirmerBoite();
    } else { e.note = LABEL + ' « ' + nom + ' » remplie : clique « Enregistrer » dans OBC.'; ecrireEtat(e); afficherEtat(); }
    // Enregistrement réussi = la fenêtre se ferme sans message d'erreur ; la présence réelle de l'origine est de toute façon revérifiée dans la liste du formulaire « Données livraison ».
    const t0 = Date.now(); let ferme = false;
    while (Date.now() - t0 < (auto ? 20000 : 300000)) {
      if (!modalOuverte()) { ferme = true; break; }
      if (/exist|d[ée]j[àa]|doublon|unique|already/i.test(erreurVisible())) break;      // OBC refuse un doublon : l'origine existe, c'est ce qu'on voulait
      await dormir(500);
    }
    if (!ferme) {
      const msg = erreurVisible();
      const fermer = modalOuverte() && [...modalOuverte().querySelectorAll('button, a')].find((b) => /fermer|annuler|close/i.test(b.textContent || ''));
      if (fermer) { fermer.click(); await dormir(1500); }
      if (/exist|d[ée]j[àa]|doublon|unique|already/i.test(msg) || await existeRecherche()) { journal(e, LABEL + ' « ' + nom + ' » existe déjà dans OBC (' + (msg || 'vue dans la liste') + ')'); return 'existe'; }
      throw new Error(LABEL + ' « ' + nom + ' » non enregistrée : la fenêtre est restée ouverte. ' + msg);
    }
    await dormir(1500);
    return 'cree';
  }
  const usinesDuLot = (e, tout) => {
    const c0 = e.lot.connaissement, vu = new Set(), r = [];
    [{ code: c0.usine_code, nom: c0.usine_nom }].concat(tout ? (c0.usines_toutes || []) : []).forEach((u) => { const code = String(u.code || '').trim().toUpperCase(), nom = String(u.nom || u.code || '').trim().toUpperCase(); if (code && nom && !vu.has(code)) { vu.add(code); r.push({ code, nom }); } });
    return r;
  };
  const usinesManquantes = (e) => usinesDuLot(e, true).filter((u) => !memoUsines().includes(u.code));
  function urlReferentiel(type) {
    if (type === 'origine') return '/AgroParametrage/ParametrageOrigine';
    const f = lireFile(); if (f.urlUsine) return f.urlUsine;
    const l = [...document.querySelectorAll('a[href]')].find((x) => !x.closest('#origen-obc') && /^USINES?$/.test(N(x.textContent)) && !/Connaissement|Achat|Pesee/i.test(x.getAttribute('href')) && x.getAttribute('href') !== '#' && !/^javascript/i.test(x.getAttribute('href')));
    return l ? l.getAttribute('href') : '/AgroParametrage/ParametrageUsine';
  }
  // Étape préalable / de secours : crée dans OBC les usines (toutes celles d'ORIGEN) ou l'origine du lot, puis enchaîne.
  async function sousEtapeOrigine(e) {
    const type = e.sous || 'origine', usine = type === 'usine', c0 = e.lot.connaissement;
    const fin = () => {
      e.sous = null; if (usine) e.usinesOk = true; else e.origineOk = true; ecrireEtat(e);
      if (e.preEtape) return 'suite';
      journal(e, (usine ? 'Usine' : 'Origine') + ' prête : retour aux données livraison'); location.href = PAGES[7]; return 'navigation';
    };
    const page = urlReferentiel(type);
    // OBC ajoute parfois un complément à l'adresse (ex. /Index) : on reconnaît la page par son début, comme pour les autres écrans, sinon le robot la rouvre sans fin.
    // OBC redirige /AgroParametrage/ParametrageOrigine vers /AgroParametrage/Index?xMenuParam=4 (même écran « Origine ») : les deux adresses sont la bonne page.
    const adresseOk = location.pathname.toLowerCase().startsWith(page.split('?')[0].toLowerCase()) || (!usine && /^\/agroparametrage\/index/i.test(location.pathname) && new URLSearchParams(location.search).get('xMenuParam') === '4');
    if (!adresseOk) {
      e.navRef = (e.navRef || 0) + 1; ecrireEtat(e);
      if (e.navRef > 3) { e.navRef = 0; ecrireEtat(e); throw new Error((usine ? 'Usines' : 'Origine') + ' : OBC ne reste pas sur ' + page + ' (page atteinte : ' + location.pathname + ')'); }
      journal(e, (usine ? 'Usines' : 'Origine') + ' : ouverture de ' + page); location.href = page; return 'navigation';
    }
    if (e.navRef) { e.navRef = 0; ecrireEtat(e); }
    await attendre(() => document.querySelector('table tbody tr') || /aucun|no data|pas de donn/i.test(document.body.innerText), 15000, 400); await dormir(1000);
    if (usine) {
      const liste = e.preEtape ? usinesManquantes(e) : usinesDuLot(e, false);
      if (!liste.length) return fin();
      const f0 = lireFile(); f0.urlUsine = location.pathname; ecrireFile(f0);
      journal(e, 'Usines à vérifier dans OBC : ' + liste.map((u) => u.code).join(', '));
      for (const u of liste) {
        const r = await creerElement(e, 'usine', u);
        memoriserUsine(u.code); journal(e, 'Usine « ' + u.nom + ' - ' + u.code + ' » : ' + (r === 'cree' ? 'créée' : 'déjà présente'));
        await dormir(800);
      }
      return fin();
    }
    const nom = String(c0.origine || '').trim().toUpperCase();
    if (!nom) throw new Error('Origine vide dans ORIGEN');
    const r = await creerElement(e, 'origine', { nom, code: nom, tkm: num(c0.tkm) });
    memoriserOrigine(nom); journal(e, 'Origine « ' + nom + ' » : ' + (r === 'cree' ? 'créée' : 'déjà présente'));
    return fin();
  }
  async function etapeLivraison(e) {
    const lot = e.lot;
    { const [u, p] = await Promise.all([existeUsine(e), existePesee(e)]); if (u || p) { e.fait[8] = 'déjà dans OBC'; journal(e, 'Données livraison déjà saisies'); return 'suivant'; } }
    if (e.sous) return sousEtapeOrigine(e);
    if (e.statut === 'attente_enregistrement' || e.statut === 'verifier') return 'attendre';
    const f = await ouvrirFormulaire(8); if (!f) return 'navigation';
    const c = lot.connaissement;
    fixerCampagne(e);
    await listeStable(q('#txtconnaissement_brousse_idAdd')); await listeStable(q('#txttransporteur_idAdd')); await listeStable(q('#txtorigine_idAdd'));
    await setSelectTexte(q('#txtcampagne_recolte_idAdd'), new RegExp('^' + lot.campagne.recolte, 'i'), 'Récolte');
    await setSelectTexte(q('#txtconnaissement_brousse_idAdd'), c.numero, 'Connaissement brousse');
    await dormir(1500);
    // OBC remplit normalement commodité, type, certification et fournisseur à partir du connaissement brousse, mais pas toujours
    // (ou sans rafraîchir l'affichage) : on les renseigne nous-mêmes, comme dans le connaissement brousse.
    { const cm = q('#txtcommodite_idAdd'); if (cm) await setSelectTexte(cm, /^CACAO/i, 'Commodité');
      await dormir(600); await listeStable(q('#txttype_commodite_idAdd'));
      await setSelectTexte(q('#txttype_commodite_idAdd'), new RegExp('^' + c.type_commodite, 'i'), 'Type commodité');
      if (c.certification) await setSelectTexte(q('#txtcertification_idAdd'), new RegExp('^' + c.certification, 'i'), 'Certification');
      if (e.ids.fournisseur_id && !setSelect(q('#txtid_fournisseurAdd'), e.ids.fournisseur_id)) throw new Error('Coopérative (id ' + e.ids.fournisseur_id + ') absente de la liste Fournisseur des données livraison');
      await dormir(800);
      const cb = q('#txtconnaissement_brousse_idAdd'); if (cb && !cb.value) { await setSelectTexte(cb, c.numero, 'Connaissement brousse'); await dormir(1200); } }
    setInput(q('#txtconnaissement_usine_dateAdd'), isoDate(c.date));
    if (!q('#txtconnaissement_usine_numeroAdd').value) setInput(q('#txtconnaissement_usine_numeroAdd'), c.numero);
    { const selO = q('#txtorigine_idAdd'); await listeStable(selO);
      if (!selO || selO.options.length <= 1) throw new Error('OBC ne répond pas : la liste des origines est vide (non chargée), rien n\'est créé');
      const oO = await attendre(() => optionParTexte(selO, exact(c.origine)), 5000, 300);
      if (!oO) {
        // L'origine n'existe pas encore dans OBC (référentiel à part) : on la crée (entité ECORIGINE, libellé = code = localité, TKM du connaissement), puis on revient ici.
        if (!c.origine) throw new Error('Origine du connaissement vide dans ORIGEN');
        if (e.origineEssayee) throw new Error('Origine « ' + c.origine + ' » toujours absente de la liste après sa création');
        e.origineEssayee = true; e.sous = 'origine'; ecrireEtat(e); journal(e, 'Origine « ' + c.origine + ' » absente d\'OBC : création');
        location.href = '/AgroParametrage/ParametrageOrigine'; return 'navigation';
      }
      setSelect(selO, oO.value); }
    setInput(q('#txtconnaissement_usine_cout_tkmAdd'), num(c.tkm));
    await setSelectTexte(q('#txtdestination_idAdd'), exact(c.destination), 'Destination', c.destination);
    const nomTr = e.ids.transporteur_nom || e.ids.transporteur_nouveau; if (nomTr) await setSelectTexte(q('#txttransporteur_idAdd'), exact(nomTr), 'Transporteur', nomTr);
    await dormir(600);
    if (!q('#txtconnaissement_immatriculation_vehiculeAdd').value) setInput(q('#txtconnaissement_immatriculation_vehiculeAdd'), lot.transporteur.immat_vehicule);
    if (!q('#txtconnaissement_immatriculation_remorqueAdd').value) setInput(q('#txtconnaissement_immatriculation_remorqueAdd'), lot.transporteur.immat_remorque);
    if (!q('#txtconnaissement_nom_chauffeurAdd').value) setInput(q('#txtconnaissement_nom_chauffeurAdd'), lot.transporteur.chauffeur);
    { const selU = q('#txtusine_idAdd'); await listeStable(selU);
      const reU = new RegExp('-\\s*' + c.usine_code + '\\s*$', 'i');
      if (selU && selU.options.length > 1 && !(await attendre(() => optionParTexte(selU, reU), 4000, 300))) {
        if (e.usineEssayee) throw new Error('Usine « ' + c.usine_code + ' » toujours absente de la liste après sa création');
        e.usineEssayee = true; e.sous = 'usine'; ecrireEtat(e); journal(e, 'Usine « ' + c.usine_code + ' » absente d\'OBC : création');
        location.href = urlReferentiel('usine'); return 'navigation';
      }
      await setSelectTexte(selU, reU, 'Usine'); }
    // Sacs : « chargé » = ceux du connaissement (traçabilité) ; « réceptionné » = ceux acceptés à l'usine, d'après le ticket de pesée (le ticket fait foi pour la suite). À défaut de ticket dans le lot : ceux du connaissement.
    const sacsTicket = lot.pesee && Number(lot.pesee.sacs_acceptes) > 0 ? Number(lot.pesee.sacs_acceptes) : c.sacs_declares;
    // Poids : le formulaire a aussi Poids brut réceptionné, Poids net chargé et Poids net réceptionné, à côté de Poids brut chargé — on ne les
    // remplissait pas, pensant qu'OBC les calculait tout seul. Il recalcule parfois Net chargé (Brut chargé − 1 kg/sac), mais jamais Brut/Net
    // réceptionné, qui restent à 0 ; comme OBC calcule ensuite Net réceptionné = Brut réceptionné − sacs réceptionnés, ça donne un net négatif
    // (constaté le 03/12/2026 : SC070437-2026-2-14 → Net réceptionné -472, SC020244-2026-2-1 → Net chargé resté à 0). On les renseigne nous-mêmes,
    // à partir du ticket de pesée déjà connu dans ORIGEN (entrée − sortie = brut, moins la tare = net) ; à défaut de ticket, on calque sur le déclaré.
    const nb = (x) => { const v = Number(num(x)); return isFinite(v) ? v : NaN; };
    const brutDeclare = nb(c.poids_brut_declare) || 0;
    const netCharge = Math.round((brutDeclare - c.sacs_declares) * 100) / 100;
    const aTicket = lot.pesee && isFinite(nb(lot.pesee.poids_entree)) && nb(lot.pesee.poids_entree) > 0 && isFinite(nb(lot.pesee.poids_sortie));
    const brutReceptionne = aTicket ? Math.round((nb(lot.pesee.poids_entree) - nb(lot.pesee.poids_sortie)) * 100) / 100 : brutDeclare;
    const tareReceptionne = aTicket && Number(lot.pesee.tare_sacs) > 0 ? Number(lot.pesee.tare_sacs) : sacsTicket;
    const netReceptionne = Math.round((brutReceptionne - tareReceptionne) * 100) / 100;
    setInput(q('#txtconnaissement_usine_nb_sacs_chargeAdd'), c.sacs_declares); setInput(q('#txtconnaissement_usine_nb_sacs_receptionneAdd'), sacsTicket);
    setInput(q('#txtconnaissement_usine_poids_brut_chargeAdd'), c.poids_brut_declare || ''); setInput(q('#txtconnaissement_usine_poids_refactionAdd'), '0');
    setInput(q('#txtconnaissement_usine_poids_brut_receptionneAdd'), brutReceptionne || '');
    setInput(q('#txtconnaissement_usine_poids_net_chargeAdd'), netCharge || '');
    setInput(q('#txtconnaissement_usine_poids_net_receptionneAdd'), netReceptionne || '');
    ['nb_sacs_charge', 'poids_brut_charge', 'poids_brut_receptionne', 'poids_net_charge', 'poids_net_receptionne'].forEach((k) => { const el = q('#txtconnaissement_usine_' + k + 'Add'); if (el) el.dispatchEvent(new Event('focusout', { bubbles: true })); });
    { const m = await reappliquer(f); if (m.length) throw new Error('Liste non prise en compte par OBC : ' + m.join(', ')); }
    // OBC écrase parfois ces champs tout seul après coup (recalcul déclenché par un autre champ) : on revérifie juste avant « Enregistrer » et on force si besoin.
    { const forcer = (id, val) => { const el = q('#' + id); if (el && Math.abs((nb(el.value) || 0) - val) > 0.5) setInput(el, val); };
      forcer('txtconnaissement_usine_poids_brut_receptionneAdd', brutReceptionne);
      forcer('txtconnaissement_usine_poids_net_chargeAdd', netCharge);
      forcer('txtconnaissement_usine_poids_net_receptionneAdd', netReceptionne); }
    e.note = 'Livraison ' + c.numero + ' : ' + c.sacs_declares + ' sacs chargés (brut ' + (c.poids_brut_declare || '?') + ', net ' + netCharge + '), ' + sacsTicket + ' réceptionnés (brut ' + brutReceptionne + ', net ' + netReceptionne + (aTicket ? ' — ticket de pesée' : ' — pas de ticket, calqué sur le déclaré') + '), TKM ' + c.tkm + ', usine ' + c.usine_code + '.'; return 'rempli';
  }
  async function etapePesee(e) {
    const lot = e.lot;
    { const ex = await existePesee(e);
      if (ex) {
        const nv = (i) => Number(String(ex.c[i] || '').replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'));
        // Correction demandée depuis ORIGEN (lot.reprise_maj) : la pesée d'OBC ne correspond plus à ORIGEN (kilo corrigé dans le SAIGIC). Même procédure que « Refaire depuis la pesée » : bordereau d'abord, puis pesée, vérifiés l'un après l'autre.
        const attMaj = Number(e.lot.pesee.poids_net_paye_attendu);
        // Pesée enregistrée dans OBC SANS commodité ou SANS type (OBC a effacé la liste avant l'enregistrement) : le bordereau reste alors grisé. Si aucun bordereau ne la suit, on la supprime (elle seule) et on la refait complète.
        const videP = (i) => { const t = String(ex.c[i] || '').trim(); return !t || t === '--'; };
        if (videP(11) || videP(12)) {
          const bor0 = await existeBordereau(e);
          if (bor0) throw new Error('Pesée ' + e.lot.pesee.code + ' enregistrée dans OBC sans ' + [videP(11) ? 'commodité' : '', videP(12) ? 'type' : ''].filter(Boolean).join(' ni ') + ', et un bordereau existe déjà : rien n\'est supprimé. Utilise « Refaire à partir de la pesée ».');
          await supprimerLigne('AgroAchatPeseeBrousse', ex); journal(e, 'Pesée incomplète (' + [videP(11) ? 'commodité' : '', videP(12) ? 'type' : ''].filter(Boolean).join(', ') + ' vide) : supprimée dans OBC, refaite complète');
          if (await encore(existePesee, e)) throw new Error('Pesée incomplète : elle est toujours dans OBC après suppression : arrêt' + repSuppr() + '');
          if (e.fait) { delete e.fait[9]; delete e.fait[10]; }
        } else
        if (e.lot.reprise_maj && nv(10) > 0 && isFinite(attMaj) && Math.abs(nv(10) - attMaj) >= 0.5) {
          const bor = await existeBordereau(e);
          if (bor && bor.illisible) throw new Error('Correction : OBC plante en affichant le bordereau de ' + e.lot.connaissement.numero + ' : rien n\'a été supprimé. Corrige à la main ou dis-le-moi.');
          if (bor) { await supprimerLigne('AgroAchatBordereauReception', bor); journal(e, 'Correction : bordereau supprimé dans OBC (net payé OBC ' + ex.c[10] + ' ≠ ORIGEN ' + attMaj + ')'); if (await encore(existeBordereau, e)) throw new Error('Correction : le bordereau est toujours dans OBC après suppression : arrêt' + repSuppr() + ', la pesée n\'est pas touchée'); }
          await supprimerLigne('AgroAchatPeseeBrousse', ex); journal(e, 'Correction : pesée supprimée dans OBC (refaite avec ORIGEN)');
          if (await encore(existePesee, e)) throw new Error('Correction : la pesée est toujours dans OBC après suppression : arrêt' + repSuppr() + '');
          if (e.fait) { delete e.fait[9]; delete e.fait[10]; }
        } else {
        if (!(nv(5) > 0) || !(nv(8) > 0) || !(nv(10) > 0)) throw new Error('Pesée ' + e.lot.pesee.code + ' DÉJÀ ENREGISTRÉE avec des poids à zéro dans OBC (brut ' + ex.c[5] + ', net livré ' + ex.c[8] + ', net payé ' + ex.c[10] + '). À refaire : supprimer dans OBC, dans cet ordre, 1) le bordereau ' + ((e.lot.bordereau && e.lot.bordereau.numero) || '') + ', 2) la pesée ' + e.lot.pesee.code + ' ; Noah reprend ensuite à la pesée.');
        e.fait[9] = 'déjà dans OBC'; journal(e, 'Pesée déjà saisie'); return 'suivant';
        }
      } } 
    if (e.statut === 'attente_enregistrement' || e.statut === 'verifier') return 'attendre';
    const f = await ouvrirFormulaire(9); if (!f) return 'navigation';
    const p = lot.pesee, c = lot.connaissement;
    fixerCampagne(e);
    await listeStable(q('#txtconnaissement_usine_idAdd')); await listeStable(q('#txtqualite_idAdd'));
    await setSelectTexte(q('#txtconnaissement_usine_idAdd'), c.numero, 'Connaissement usine');
    await dormir(1500);
    // OBC remplit la récolte tout seul depuis le connaissement usine choisi ; on vérifie, et on la renseigne nous-mêmes si elle est restée vide.
    { const rs = q('#txtcampagne_recolte_idAdd'); if (rs && !rs.value) { await attendre(() => rs.options.length > 1, 4000, 300); if (!rs.value) await setSelectTexte(rs, new RegExp('^' + lot.campagne.recolte, 'i'), 'Récolte'); } }
    // Le formulaire pesée porte aussi commodité, type et certification : OBC ne les remplit « pas toujours » à partir du connaissement usine (comme pour les données livraison). On les renseigne nous-mêmes, tôt (ce sont des champs amont, rien ne les écrase après).
    { const cm = q('#txtcommodite_idAdd'); if (cm && !cm.value) await setSelectTexte(cm, /^CACAO/i, 'Commodité');
      const tc = q('#txttype_commodite_idAdd'); if (tc && !tc.value) { await dormir(600); await listeStable(tc); await setSelectTexte(tc, new RegExp('^' + c.type_commodite, 'i'), 'Type commodité'); }
      const ce = q('#txtcertification_idAdd'); if (ce && !ce.value && c.certification) { await dormir(400); await setSelectTexte(ce, new RegExp('^' + c.certification, 'i'), 'Certification'); } }
    setInput(q('#txtpesee_brousse_dateAdd'), isoDate(p.date || c.date)); setInput(q('#txtpesee_brousse_numeroAdd'), p.code);
    setInput(q('#txtpesee_brousse_poids_entreeAdd'), num(p.poids_entree)); setInput(q('#txtpesee_brousse_poids_sortieAdd'), num(p.poids_sortie));
    if (p.date_entree) setInput(q('#txtpesee_brousse_date_entreeAdd'), p.date_entree); if (p.date_sortie) setInput(q('#txtpesee_brousse_date_sortieAdd'), p.date_sortie);
    if (p.pont) { setInput(q('#txtpesee_brousse_pont_entreeAdd'), p.pont); setInput(q('#txtpesee_brousse_pont_sortieAdd'), p.pont); }
    // rubriques qualité : celles qu'OBC connaît pour le cacao
    const rubs = await getJson('/AppMethods1/LoadAgroRubriquesQualiteByCommoditeId?CommoditeId=2');
    const paires = []; (p.qualite || []).forEach((qv) => { const r = rubs.find((x) => { const a = N(x.Text).replace(/\s*\[.*$/, ''), b = N(qv.rubrique); return a === b || a.startsWith(b) || b.startsWith(a); }); if (r && qv.valeur != null && !paires.some((x) => x.id === r.Value)) paires.push({ id: r.Value, valeur: num(qv.valeur), lib: r.Text }); });
    for (let i = 0; i < paires.length; i++) {
      if (i > 0 && !q('#txtcommodite_rubriques_qualite_idAdd' + i)) { const b = q('#btnNewLineDetailsRubriqueQualitePeseeBrousse'); if (b) b.click(); await attendre(() => q('#txtcommodite_rubriques_qualite_idAdd' + i), 5000); }
      const sel = q('#txtcommodite_rubriques_qualite_idAdd' + i); if (!sel) break;
      await attendreOption(sel, /./); setSelect(sel, paires[i].id); setInput(q('#txtcommodite_rubriques_qualite_valeurAdd' + i), paires[i].valeur);
    }
    // Réfaction (retenue de poids pour qualité) : celle du SAIGIC ; à défaut brut − tare − net payé attendu.
    const refac = Number(p.refaction) > 0 ? Number(p.refaction) : Math.max(0, Math.round(((Number(num(p.poids_entree)) - Number(num(p.poids_sortie))) - Number(num(p.tare_sacs)) - (Number(p.poids_net_paye_attendu) || 0)) * 100) / 100);
    setInput(q('#txtpesee_brousse_sacs_dechargesAdd'), p.sacs_decharges != null ? p.sacs_decharges : p.sacs_acceptes); setInput(q('#txtpesee_brousse_sacs_acceptesAdd'), p.sacs_acceptes);
    setInput(q('#txtpesee_brousse_tare_sacs_acceptesAdd'), num(p.tare_sacs)); setInput(q('#txtpesee_brousse_tare_palettesAdd'), '0'); setInput(q('#txtpesee_brousse_poids_refactionAdd'), String(refac));
    if (p.classement) await setSelectTexte(q('#txtqualite_idAdd'), exact(p.classement), 'Classement', p.classement);
    ['poids_entree', 'poids_sortie', 'sacs_decharges', 'sacs_acceptes', 'tare_sacs_acceptes', 'tare_palettes', 'poids_refaction'].forEach((k) => { const el = q('#txtpesee_brousse_' + k + 'Add'); if (el) el.dispatchEvent(new Event('focusout', { bubbles: true })); });
    // Fournisseur et origine : renseignés EN DERNIER, après tous les autres champs de l'écran (poids, rubriques qualité,
    // réfaction, classement). OBC les efface à chaque champ rempli plus haut ; les régler plus tôt (comme avant la 0.4.58)
    // revenait à les faire écraser puis les rattraper après coup. Les régler une fois tous les autres champs posés laisse
    // moins de choses, après eux, susceptibles de les effacer encore (24/11/2026 : échec persistant malgré la patience de la 0.4.57).
    { const fo = q('#txtid_fournisseurAdd'); if (fo && e.ids.fournisseur_id) { await attendre(() => [...fo.options].some((o) => o.value === String(e.ids.fournisseur_id)), 6000, 300); if (!setSelect(fo, e.ids.fournisseur_id)) throw new Error('Coopérative (id ' + e.ids.fournisseur_id + ') absente de la liste Fournisseur de la pesée (' + fo.options.length + ' choix)'); } }
    { const og = q('#txtorigine_idAdd'); if (og && !og.value) { await listeStable(og); const oo = await attendre(() => optionParTexte(og, exact(c.origine)), 4000, 300); if (oo) setSelect(og, oo.value); else journal(e, 'Pesée : origine « ' + c.origine + ' » absente de la liste, laissée vide'); } }
    await dormir(800);
    { const m = await reappliquer(f); if (m.length) throw new Error('Liste non prise en compte par OBC : ' + m.join(', ')); }
    // Reprises multiples : OBC remet parfois le fournisseur (ou la certification) à vide plusieurs fois de suite même après
    // reappliquer ; une seule reprise (jusqu'à la 0.4.56) ne suffisait pas toujours.
    { const fo = q('#txtid_fournisseurAdd'), ce = q('#txtcertification_idAdd'), cmx = q('#txtcommodite_idAdd'), tcx = q('#txttype_commodite_idAdd');
      for (let t = 0; t < 3; t++) {
        const manq = []; if (fo && e.ids.fournisseur_id && fo.value !== String(e.ids.fournisseur_id)) manq.push('fournisseur'); if (ce && c.certification && !ce.value) manq.push('certification'); if (cmx && !cmx.value) manq.push('commodité'); if (tcx && !tcx.value) manq.push('type');
        if (!manq.length) break;
        await dormir(1500 + t * 700);
        if (fo && e.ids.fournisseur_id && fo.value !== String(e.ids.fournisseur_id)) setSelect(fo, e.ids.fournisseur_id);
        if (ce && c.certification && !ce.value) await setSelectTexte(ce, new RegExp('^' + c.certification, 'i'), 'Certification');
        if (cmx && !cmx.value) await setSelectTexte(cmx, /^CACAO/i, 'Commodité');
        if (tcx && !tcx.value) { await dormir(500); await listeStable(tcx); await setSelectTexte(tcx, new RegExp('^' + c.type_commodite, 'i'), 'Type commodité'); }
        await dormir(800 + t * 400);
      }
      const vu = (id) => { const el = q(id); return el ? (((el.selectedOptions[0] || {}).text || el.value || 'vide') + (el.disabled ? ' [verrouillé]' : '') + ' (' + el.options.length + ' choix)') : 'absent'; };
      e.diagPesee = 'commodité=' + vu('#txtcommodite_idAdd') + ' ; type=' + vu('#txttype_commodite_idAdd') + ' ; certification=' + vu('#txtcertification_idAdd') + ' ; fournisseur=' + vu('#txtid_fournisseurAdd') + ' ; origine=' + vu('#txtorigine_idAdd');
      const manq2 = []; if (fo && e.ids.fournisseur_id && fo.value !== String(e.ids.fournisseur_id)) manq2.push('fournisseur (vu : « ' + ((fo.selectedOptions[0] || {}).text || fo.value || 'vide') + ' », attendu id ' + e.ids.fournisseur_id + ')'); if (ce && c.certification && !ce.value) manq2.push('certification'); if (cmx && !cmx.value) manq2.push('commodité'); if (tcx && !tcx.value) manq2.push('type');
      if (manq2.length) throw new Error('Pesée : OBC n\'a pas retenu ' + manq2.join(' ni ') + ' (rien n\'est enregistré). Vu à l\'écran : ' + e.diagPesee);
      journal(e, 'Pesée, réglage final : ' + e.diagPesee);
    }
    { const rs = q('#txtcampagne_recolte_idAdd'); if (rs && !rs.value) throw new Error('Pesée : la récolte (' + lot.campagne.recolte + ') n\'est pas renseignée : rien n\'est enregistré'); }
    // Cases CALCULÉES par OBC (poids brut, net livré, net payé) : OBC les laisse parfois à 0. On les contrôle et, au besoin, on y écrit la valeur d'ORIGEN.
    {
      const brutA = Math.round((Number(num(p.poids_entree)) - Number(num(p.poids_sortie))) * 100) / 100, livreA = Math.round((brutA - Number(num(p.tare_sacs))) * 100) / 100, payeA = Math.round((livreA - refac) * 100) / 100 ;
      const att = [['poids_brut', brutA, 'Poids brut'], ['poids_net_livre', livreA, 'Poids net livré'], ['poids_net_paye', Number(p.poids_net_paye_attendu) || payeA, 'Poids net payé']];
      const lireP = (k) => { const el = q('#txtpesee_brousse_' + k + 'Add'); const v = Number(String(el ? el.value : '').replace(/[\s\u00a0\u202f]/g, '').replace(',', '.')); return isFinite(v) ? v : NaN; };
      const bonP = () => att.every(([k, w]) => Math.abs(lireP(k) - w) < 0.5);
      for (let t = 0; t < 4 && !bonP(); t++) { ['poids_entree', 'poids_sortie', 'sacs_acceptes', 'tare_sacs_acceptes', 'poids_refaction'].forEach((k) => { const el = q('#txtpesee_brousse_' + k + 'Add'); if (el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('focusout', { bubbles: true })); } }); await dormir(700); }
      const forces = [];
      att.forEach(([k, w, nom]) => { if (Math.abs(lireP(k) - w) < 0.5) return; const el = q('#txtpesee_brousse_' + k + 'Add'); if (el) { const virg = !/\./.test(el.value || ''); el.value = virg ? String(w).replace('.', ',') : String(w); ['input', 'change'].forEach((ev) => el.dispatchEvent(new Event(ev, { bubbles: true }))); forces.push(nom); } });
      if (forces.length) { journal(e, 'Pesée : cases forcées avec la valeur ORIGEN : ' + forces.join(', ')); await dormir(300); }
      if (!bonP()) throw new Error('Pesée : OBC n\'a pas calculé poids brut / net livré / net payé (brut ' + lireP('poids_brut') + ', net livré ' + lireP('poids_net_livre') + ', net payé ' + lireP('poids_net_paye') + ') : rien n\'est enregistré');
    }
    e.note = 'Pesée ' + p.code + ' : entrée ' + p.poids_entree + ' / sortie ' + p.poids_sortie + ', ' + paires.length + ' rubriques qualité, ' + p.classement + '. Poids net payé attendu : ' + p.poids_net_paye_attendu + '.'; return 'rempli';
  }
  async function etapeBordereau(e) {
    const lot = e.lot, b = lot.bordereau;
    let exB = await existeBordereau(e);
    // Correction du BIC demandée depuis ORIGEN (lot.correction_bic) : le bordereau d'OBC porte l'ancienne retenue. On le supprime (lui seul), vérifié, puis on le refait avec les valeurs d'ORIGEN (BIC à 0).
    if (exB && (lot.correction_bic || lot.refaire_bordereau) && !e.fait.bic_supprime) {
      if (exB.illisible) throw new Error('Reprise du bordereau : OBC plante en affichant le bordereau de ' + lot.connaissement.numero + ' : rien n\'a été supprimé. Corrige à la main ou dis-le-moi.');
      await supprimerLigne('AgroAchatBordereauReception', exB); journal(e, (lot.correction_bic ? 'Correction BIC' : 'Reprise du bordereau demandée depuis ORIGEN') + ' : ancien bordereau supprimé dans OBC');
      if (await encore(existeBordereau, e)) throw new Error('Reprise du bordereau : le bordereau est toujours dans OBC après suppression : arrêt' + repSuppr() + '');
      e.fait.bic_supprime = true; ecrireEtat(e); exB = null;
    }
    if (exB) { e.fait[10] = 'déjà dans OBC'; journal(e, 'Bordereau déjà saisi'); return 'suivant'; }
    if (e.statut === 'attente_enregistrement' || e.statut === 'verifier') return 'attendre';
    { const pe = await existePesee(e);
      if (pe) { const v = (i) => { const t = String(pe.c[i] || '').trim(); return !t || t === '--'; };
        if (v(11) || v(12)) throw new Error('Pesée ' + lot.pesee.code + ' enregistrée dans OBC sans ' + [v(11) ? 'commodité' : '', v(12) ? 'type' : ''].filter(Boolean).join(' ni ') + ' : le bordereau ne peut pas s\'enregistrer. Relance le camion : Noah supprime cette pesée incomplète et la refait.'); } }
    const f = await ouvrirFormulaire(10); if (!f) return 'navigation';
    fixerCampagne(e);
    await listeStable(q('#txtpesee_brousse_idAdd'));
    await setSelectTexte(q('#txtpesee_brousse_idAdd'), lot.pesee.code, 'Pesée brousse');
    // Après le choix de la pesée, OBC résout le fournisseur du bordereau à partir d'elle (pas de champ Fournisseur
    // direct sur ce formulaire) : 1,5 s ne suffisait pas toujours (23/11/2026, « fournisseur du bordereau introuvable »
    // sur SC082296-2026-2-8, alors que deux connaissements voisins de la même coopérative venaient de réussir).
    // 0.4.92 : pause plus longue aux reprises (16/12/2026, SC081885-2026-2-51 : le formulaire a été rempli et enregistré dans la même seconde, OBC n'avait pas encore recalculé BIC, transport et net depuis la pesée, puis « fournisseur introuvable »).
    { const nRep = Math.min(4, ((lireFile().relances || {})[e.lot.achat_id] || 0) + (e.retriesInc || 0)); await dormir(3000 + nRep * 6000); if (nRep) journal(e, 'Bordereau : attente de ' + Math.round((3000 + nRep * 6000) / 1000) + ' s après le choix de la pesée (reprise n° ' + nRep + ')'); }
    setInput(q('#txtbordereau_reception_dateAdd'), isoDate(b.date)); setInput(q('#txtbordereau_reception_numeroAdd'), b.numero);
    setInput(q('#txtbordereau_reception_pu_commoditeAdd'), num(b.pu_commodite)); setInput(q('#txtbordereau_reception_retenue_pu_bicAdd'), num(b.pu_bic));
    setInput(q('#txtbordereau_reception_retenue_pu_mandatAdd'), '0'); setInput(q('#txtbordereau_reception_retenue_pu_miseencompteAdd'), '0');
    setInput(q('#txtbordereau_reception_retenue_pu_revolvingAdd'), num(b.pu_revolving || 0)); setInput(q('#txtbordereau_reception_retenue_pu_avanceAdd'), '0');
    setInput(q('#txtbordereau_reception_gain_pu_commissionAdd'), num(b.pu_commission || 0)); setInput(q('#txtbordereau_reception_gain_pu_transportAdd'), num(b.pu_transport));
    // Comptabilisation (livraison produit, facturation) : valeurs par défaut d'OBC, on n'y touche JAMAIS.
    await dormir(1200);
    { const m = await reappliquer(f, 800); if (m.length) throw new Error('Liste non prise en compte par OBC : ' + m.join(', ')); }
    // « Mode de paiement » (DGI) : OBC garde « Enregistrer » INACTIF tant que ce champ est vide (constaté en direct le 03/12/2026 : tous les montants étaient justes, le bouton ne s'activait qu'après le choix d'un mode).
    // ORIGEN ne connaît pas le mode de paiement des coopératives : valeur par défaut ci-dessous (à changer ici si la comptabilité en veut une autre). Noté dans le journal du camion.
    { const MODE_PAIEMENT_DEFAUT = 'Virement';
      const sm = q('#txtmode_paiement_dgiAdd');
      if (sm && !sm.value) { const o = [...sm.options].find((x) => x.value && x.text.trim().toLowerCase() === MODE_PAIEMENT_DEFAUT.toLowerCase());
        if (o) { setSelect(sm, o.value); try { const jq = window.jQuery || window.$; if (jq) { try { jq(sm).selectpicker('val', o.value); } catch (_) {} jq(sm).trigger('change'); } } catch (_) {} journal(e, 'Mode de paiement DGI vide dans OBC : « ' + o.text.trim() + ' » choisi par défaut'); await dormir(600); }
        else journal(e, 'Mode de paiement DGI : « ' + MODE_PAIEMENT_DEFAUT + ' » introuvable dans la liste OBC'); } }
    // Le prix est celui d'ORIGEN (campagne) : on le FORCE, puis on vérifie les calculs d'OBC (montant brut, retenue BIC, net à payer) et on recommence si OBC n'a pas recalculé.
    const lire = (suffixe) => { const el = q('#txtbordereau_reception_' + suffixe + 'Add'), lb = q('#lblbordereau_reception_' + suffixe + 'Add'); const brut = el && el.value !== '' ? el.value : (lb ? lb.textContent : ''); const v = Number(String(brut).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.')); return isFinite(v) ? v : NaN; };
    const netPaye = Number(lot.pesee.poids_net_paye_attendu) || 0, pu = Number(num(b.pu_commodite)) || 0;
    const r2 = (x) => Math.round(x * 100) / 100, puN = (k) => Number(num(b[k] || 0)) || 0;
    const att = { brut: r2(netPaye * pu), bic: r2(netPaye * puN('pu_bic')), revolving: r2(Number(b.montant_revolving) || 0), commission: r2(netPaye * puN('pu_commission')), transport: r2(netPaye * puN('pu_transport')), net: b.net_attendu == null ? null : r2(b.net_attendu) };
    const CHAMPS = [['montant_commodite', 'brut', 'Montant brut'], ['retenue_montant_bic', 'bic', 'Retenue BIC'], ['retenue_montant_revolving', 'revolving', 'Retenue revolving'], ['gain_montant_commission', 'commission', 'Commission'], ['gain_montant_transport', 'transport', 'Transport'], ['montant_net', 'net', 'Net à payer']];
    const PUS = ['pu_commodite', 'retenue_pu_bic', 'retenue_pu_mandat', 'retenue_pu_miseencompte', 'retenue_pu_revolving', 'retenue_pu_avance', 'gain_pu_commission', 'gain_pu_transport'];
    // revolving et net : au centime près (le revolving doit être EXACTEMENT le montant de l'avance retenue, ex. 20 000 000) ; les autres cases : à 1 FCFA près
    const bon = (v, w, tol) => w == null || (isFinite(v) && Math.abs(v - w) < (tol || 1));
    const TOL = { revolving: 0.005, net: 0.005 };
    const toutBon = () => CHAMPS.every(([s, k]) => bon(lire(s), att[k], TOL[k]));
    let tentatives = 0;
    for (; tentatives < 4; tentatives++) {
      const puEl = q('#txtbordereau_reception_pu_commoditeAdd'); if (puEl && Number(num(puEl.value)) !== pu) setInput(puEl, num(b.pu_commodite));
      PUS.forEach((k) => { const el = q('#txtbordereau_reception_' + k + 'Add'); if (el) { ['keydown', 'keyup', 'input', 'change', 'focusout'].forEach((ev) => el.dispatchEvent(new Event(ev, { bubbles: true }))); try { const jq = window.jQuery || window.$; if (jq) { jq(el).trigger('keyup').trigger('change').trigger('blur'); } } catch (er) { /* ignoré */ } try { el.focus(); el.blur(); el.dispatchEvent(new FocusEvent('focus')); el.dispatchEvent(new FocusEvent('blur')); } catch (er) { /* ignoré */ } } });
      await dormir(700);
      if (toutBon()) break;
    }
    // Si OBC n'a pas calculé une case (montant, retenue, net), on y écrit nous-mêmes la valeur d'ORIGEN, dans la case ET dans son affichage.
    const corriges = [];
    CHAMPS.forEach(([s, k, nom]) => {
      const w = att[k]; if (w == null || bon(lire(s), w, TOL[k])) return;
      const el = q('#txtbordereau_reception_' + s + 'Add'), lb = q('#lblbordereau_reception_' + s + 'Add');
      if (el) { const virg = !/\./.test(el.value || ''); /* OBC stocke ses montants avec la virgule (59577,50) */ el.value = virg ? String(w).replace('.', ',') : String(w); ['input', 'change'].forEach((ev) => el.dispatchEvent(new Event(ev, { bubbles: true }))); }
      if (lb) lb.textContent = w.toLocaleString('fr-FR', { maximumFractionDigits: 2 });
      corriges.push(nom);
    });
    if (corriges.length) { journal(e, 'Cases forcées avec la valeur ORIGEN : ' + corriges.join(', ')); await dormir(300); }
    const fr = (x) => isFinite(x) ? x.toLocaleString('fr-FR') : '?';
    const vb = lire('montant_commodite'), vn = lire('montant_net');
    const verif = toutBon()
      ? ' ✓ Cases vérifiées = ORIGEN : brut ' + fr(vb) + ' (' + netPaye.toLocaleString('fr-FR') + ' kg × ' + pu + '), BIC ' + fr(lire('retenue_montant_bic')) + ', revolving ' + fr(lire('retenue_montant_revolving')) + ', net à payer ' + fr(vn) + '.' + (corriges.length ? ' (OBC n\'avait pas calculé : ' + corriges.join(', ') + ' — valeurs saisies par le robot.)' : '')
      : ' ⚠ Cases ≠ ORIGEN : brut ' + fr(vb) + ' (attendu ' + fr(att.brut) + '), revolving ' + fr(lire('retenue_montant_revolving')) + ' (attendu ' + fr(att.revolving) + '), net à payer ' + fr(vn) + ' (attendu ' + fr(att.net) + ') : ne pas enregistrer avant vérification.';
    e.note = 'Bordereau ' + b.numero + ' : PU ' + b.pu_commodite + ', BIC ' + b.pu_bic + ', transport ' + b.pu_transport + (b.montant_revolving ? ', revolving ' + b.montant_revolving : '') + '.' + verif; return 'rempli';
  }
  const EXEC = [etapeGrosTraitantTiers, etapeGrosTraitant, etapeCompteTiers, etapeCooperative, etapeTransporteur, etapeProducteur, etapeBrousse, etapeLivraison, etapePesee, etapeBordereau];

  // ---------- reprise à partir de la pesée (suppression ciblée, en aval de l'erreur uniquement) ----------
  // Ordre imposé par la chaîne OBC : bordereau, puis pesée. Rien d'autre n'est touché. Uniquement si la pesée est enregistrée avec des poids à zéro, et après confirmation.
  async function supprimerLigne(page, ligne) {
    const lien = ligne.tr.querySelector('a[href*="' + page + '/Delete/"]'); if (!lien) throw new Error('Pas de lien « Supprimer » sur cette ligne (droit de suppression absent dans OBC ?)');
    const doc = await getHtml(lien.getAttribute('href').split('?')[0]);
    const form = doc.querySelector('form[action*="/Delete/"]'); if (!form) throw new Error('Formulaire de suppression introuvable');
    const fd = new FormData(form); const corps = new URLSearchParams(); fd.forEach((v, k) => { if (typeof v === 'string') corps.append(k, v); });
    const r = await fetch(form.getAttribute('action'), { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }, body: corps.toString() });
    let txt = ''; try { txt = await r.text(); } catch (_) { /* ignoré */ }
    reponseSuppr = { http: r.status, url: r.url || '', texte: String(txt || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) };
    // Suppression refusée par OBC : on LIT (sans rien modifier) la page « Corriger » de cette ligne, pour voir quelles cases OBC laisse modifier (modifier à la place de supprimer).
    if (/"success"\s*:\s*false/i.test(txt)) { try { const ed = ligne.tr.querySelector('a[href*="' + page + '/Edit/"]'); if (ed) { const d2 = await getHtml(ed.getAttribute('href')); reponseSuppr.edition = resumeFormulaire(d2); } else reponseSuppr.edition = '(pas de lien « Corriger » sur la ligne)'; } catch (er2) { reponseSuppr.edition = '(page « Corriger » illisible : ' + (er2 && er2.message || er2) + ')'; } }
    if (!r.ok) throw new Error('OBC a refusé la suppression (HTTP ' + r.status + ')' + repSuppr());
  }
  // Résumé en lecture seule d'un formulaire : « id=valeur » ; [verrouillé] = case non modifiable.
  const resumeFormulaire = (doc, max) => { const out = []; doc.querySelectorAll('input,select,textarea').forEach((el) => { const id = el.id || el.name; if (!id || /RequestVerificationToken/i.test(id) || el.type === 'hidden' && !/id$/i.test(id)) return; let v = el.tagName === 'SELECT' ? ((el.options[el.selectedIndex] || {}).text || '').trim() : (el.value || '').trim(); const bloque = el.readOnly || el.disabled; out.push(id.replace(/^txt/, '') + '=' + v.slice(0, 30) + (bloque ? '[verrouillé]' : '')); }); const bt = [...doc.querySelectorAll('button,input[type=submit],a.btn')].map((b) => (b.textContent || b.value || '').trim()).filter(Boolean).slice(0, 6); return out.slice(0, max || 45).join(' ; ') + (bt.length ? ' | boutons : ' + bt.join(' / ') : ''); };
  // Ce qu'OBC a répondu à la dernière suppression (avant, Noah ne lisait que le code HTTP : un refus d'OBC en 200 passait inaperçu).
  let reponseSuppr = null;
  const repSuppr = () => { if (!reponseSuppr) return ''; let t = reponseSuppr.texte || ''; try { const j = JSON.parse(t); if (j && j.mess) t = j.mess; } catch (_) { /* texte brut */ } return ' — OBC a répondu (HTTP ' + reponseSuppr.http + (/Login|Account/i.test(reponseSuppr.url) ? ', renvoyé vers la connexion : session expirée ?' : '') + ') : « ' + (t || '(réponse vide)') + ' »' + (reponseSuppr.edition ? ' | Page « Corriger » (lecture seule) : ' + reponseSuppr.edition : ''); };
  // Après une suppression, OBC peut mettre quelques secondes à retirer la ligne de sa liste : on revérifie 3 fois avant de conclure qu'elle est restée.
  const encore = async (fn, e) => { for (let i = 0; i < 3; i++) { if (!(await fn(e))) return false; await dormir(2000); } return !!(await fn(e)); };
  // Enquête en LECTURE SEULE sur un camion : pour chaque maillon OBC (brousse, livraison, pesée, bordereau) : la ligne, ses liens/boutons, la page « Corriger » (cases, valeurs, verrouillées) et la page de détail. Rien n'est modifié.
  async function enqueter() {
    let e = lireEtat(), lot = e && e.lot;
    if (!lot) {
      const r = await api('echecs'); const cand = (r.lots || []); if (!cand.length) throw new Error('Aucun camion en échec dans ORIGEN : lance d\'abord « Refaire à partir de… » ou colle un lot.');
      let ch = cand[0];
      if (cand.length > 1) { const defaut = (cand.find((x) => /SC081427/.test(x.connaissement)) || cand[0]).connaissement; const rep = prompt('Quel camion enquêter ?\n' + cand.map((x) => x.connaissement).join('\n'), defaut); if (!rep) throw new Error('annulé'); ch = cand.find((x) => String(x.connaissement).trim() === rep.trim()); if (!ch) throw new Error('Numéro non reconnu'); }
      lot = ch.lot;
    }
    e = { lot, ids: {}, fait: {}, journal: [] };
    const L = ['Enquête Noah v' + VERSION + ' (lecture seule) — ' + new Date().toLocaleString('fr-FR') + ' — camion ' + lot.connaissement.numero];
    try { L.push('ORIGEN attend : ' + JSON.stringify({ bordereau: lot.bordereau, pesee: lot.pesee }).slice(0, 1500)); } catch (_) { /* facultatif */ }
    const maillons = [['Connaissement brousse', existeBrousse, 'AgroAchatConnaissementBrousse'], ['Données livraison', existeUsine, 'AgroAchatConnaissementUsine'], ['Pesée', existePesee, 'AgroAchatPeseeBrousse'], ['Bordereau', existeBordereau, 'AgroAchatBordereauReception']];
    for (const [nom, fn, page] of maillons) {
      L.push('', '== ' + nom + ' ==');
      let l; try { l = await fn(e); } catch (er) { L.push('lecture impossible : ' + (er && er.message || er)); continue; }
      if (!l) { L.push('absent d\'OBC'); continue; } if (l.illisible) { L.push('OBC plante en affichant cette liste'); continue; }
      L.push('ligne : ' + l.c.join(' | '));
      const liens = [...l.tr.querySelectorAll('a[href],button')].map((a) => ((a.title || a.textContent || '').trim().slice(0, 25) || '(icône)') + ' → ' + (a.getAttribute('href') || '(bouton)').slice(0, 80));
      L.push('liens/boutons de la ligne : ' + liens.join(' ; '));
      for (const [cle, motif] of [['Corriger', new RegExp(page + '/Edit/')], ['Détail', new RegExp(page + '/(Details?|Show|View)/')]]) {
        const a = [...l.tr.querySelectorAll('a[href]')].find((x) => motif.test(x.getAttribute('href'))); if (!a) { L.push('page « ' + cle + ' » : pas de lien'); continue; }
        try { const d = await getHtml(a.getAttribute('href')); L.push('page « ' + cle + ' » : ' + (cle === 'Corriger' ? resumeFormulaire(d, 90) : (d.body.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 700))); } catch (er) { L.push('page « ' + cle + ' » illisible : ' + (er && er.message || er)); }
      }
    }
    return L.join('\n');
  }
  const NOMS_REPRISE = { 7: 'la saisie depuis le début', 8: 'les données livraison', 9: 'la pesée', 10: 'le bordereau' };
  // k = 8 (données livraison), 9 (pesée) ou 10 (bordereau) : supprime dans OBC ce qui est après ce point (bordereau, puis pesée, puis livraison), seulement après confirmation, puis Noah refait avec ORIGEN.
  async function refaireDepuis(k, auto) {   // auto (0.4.93) : appelé par Noah lui-même, sans confirmation, jamais si un bordereau existe ; renvoie true si la reprise est lancée
    let e = lireEtat(); let reprisDepuisFile = false;
    if (!e || !e.lot) {
      // Pas de lot en mémoire (il a été mis en échec) : on le retrouve dans ORIGEN.
      try {
        const r = await api('echecs'); let cand = (r.lots || []);
        if (!cand.length) {
          // Aucun camion en échec : on propose les camions DÉJÀ SAISIS (les 20 derniers), pour tout supprimer dans OBC et recommencer. Rien n'est supprimé avant la confirmation détaillée.
          const s = await api('saisis'); const sl = (s.lots || []);
          if (!sl.length) { alert('Aucun connaissement à refaire dans ORIGEN (ni en échec, ni déjà saisi).'); return; }
          const rep = prompt('Aucun camion en échec. Camions DÉJÀ SAISIS dans OBC (les plus récents) :\n' + sl.map((x) => x.connaissement + (x.bordereau_numero ? '  (bordereau ' + x.bordereau_numero + ')' : '')).join('\n') + '\n\nTape le numéro du camion à supprimer dans OBC puis à refaire (rien ne sera supprimé avant la confirmation suivante) :', sl[0].connaissement);
          if (!rep) return; const ch0 = sl.find((x) => String(x.connaissement).trim() === rep.trim()); if (!ch0) { alert('Numéro non reconnu.'); return; }
          cand = [ch0];
        }
        let ch = cand[0];
        if (cand.length > 1) { const rep = prompt('Plusieurs connaissements en échec. Tape le numéro à refaire :\n' + cand.map((x) => x.connaissement).join('\n'), cand[0].connaissement); if (!rep) return; ch = cand.find((x) => String(x.connaissement).trim() === rep.trim()); if (!ch) { alert('Numéro non reconnu.'); return; } }
        e = { v10: true, lot: ch.lot, etape: k === 7 ? 1 : k, statut: 'a_faire', ids: {}, fait: {}, journal: [], pause: false, erreur: null, note: '', enFile: true }; reprisDepuisFile = ch.achat_id;
      } catch (er) { alert('Noah ne retrouve pas le lot dans ORIGEN : ' + (er && er.message || er)); return; }
    }
    try {
      const brs = k <= 7 ? await existeBrousse(e) : null, liv = k <= 8 ? await existeUsine(e) : null, pes = k <= 9 ? await existePesee(e) : null, bor = await existeBordereau(e);
      [['connaissement brousse', brs], ['données livraison', liv], ['pesée', pes], ['bordereau', bor]].forEach(([n, x]) => { if (x && x.illisible) throw new Error('OBC plante en affichant la liste « ' + n + ' » : rien n\'a été supprimé. Corrige à la main ou dis-le-moi.'); });
      if (auto && bor) throw new Error('un bordereau existe déjà dans OBC pour ce camion : pas de suppression automatique');
      const nv = (i) => Number(String(pes && pes.c[i] || '').replace(/[\s  ]/g, '').replace(',', '.'));
      const attP = Number(e.lot.pesee.poids_net_paye_attendu) || NaN;
      // Depuis la pesée seulement : une pesée identique à ORIGEN est protégée. Depuis les données livraison ou le bordereau, c'est ton choix explicite (confirmation ci-dessous).
      if (k === 9 && pes && nv(5) > 0 && nv(8) > 0 && nv(10) > 0 && isFinite(attP) && Math.abs(nv(10) - attP) < 0.5 && !confirm('La pesée ' + e.lot.pesee.code + ' a les bons poids dans OBC (net payé ' + pes.c[10] + ').\n\nLa supprimer quand même pour la refaire (par exemple parce qu\'elle a été enregistrée sans fournisseur ni certification) ?')) return;
      const lignes = []; if (bor) lignes.push('le bordereau ' + (e.lot.bordereau && e.lot.bordereau.numero || '')); if (pes) lignes.push('la pesée ' + e.lot.pesee.code + ' (brut ' + pes.c[5] + ', net payé ' + pes.c[10] + ')'); if (liv) lignes.push('les données livraison ' + e.lot.connaissement.numero); if (brs) lignes.push('le connaissement brousse ' + e.lot.connaissement.numero);
      if (lignes.length && !auto && !confirm('SUPPRIMER dans OBC, dans cet ordre (camion ' + e.lot.connaissement.numero + ' uniquement) :\n' + lignes.map((x, i) => (i + 1) + ') ' + x).join('\n') + '\n\nLa suppression est définitive. Rien d\'autre ne sera touché. Noah refera ensuite ' + NOMS_REPRISE[k] + (k < 10 ? ' et la suite' : '') + ' avec les valeurs d\'ORIGEN. Continuer ?')) return;
      if (bor) { await supprimerLigne('AgroAchatBordereauReception', bor); journal(e, 'Bordereau supprimé dans OBC (reprise à partir de ' + NOMS_REPRISE[k] + ')'); if (await encore(existeBordereau, e)) throw new Error('Le bordereau est toujours dans OBC après suppression : arrêt' + repSuppr() + ', rien d\'autre n\'est touché'); }
      if (pes) { await supprimerLigne('AgroAchatPeseeBrousse', pes); journal(e, 'Pesée supprimée dans OBC (reprise à partir de ' + NOMS_REPRISE[k] + ')'); if (await encore(existePesee, e)) throw new Error('La pesée est toujours dans OBC après suppression : arrêt' + repSuppr() + ''); }
      if (liv) { await supprimerLigne('AgroAchatConnaissementUsine', liv); journal(e, 'Données livraison supprimées dans OBC (reprise à partir de ' + NOMS_REPRISE[k] + ')'); if (await encore(existeUsine, e)) throw new Error('Les données livraison sont toujours dans OBC après suppression : arrêt' + repSuppr() + ''); }
      if (brs) { await supprimerLigne('AgroAchatConnaissementBrousse', brs); journal(e, 'Connaissement brousse supprimé dans OBC (reprise depuis le début)'); if (await encore(existeBrousse, e)) throw new Error('Le connaissement brousse est toujours dans OBC après suppression : arrêt' + repSuppr() + ''); }
      if (reprisDepuisFile) { try { await api('reprendre', { achat_id: e.lot.achat_id }); } catch (er) { /* la file sera resynchronisée à la fin du lot */ } ecrireEtat(e); }
      const e2 = lireEtat(); e2.etape = k === 7 ? 1 : k; if (k === 7) e2.ids = {}; e2.statut = 'a_faire'; e2.erreur = null; e2.pause = false; e2.note = 'Reprise à partir de ' + NOMS_REPRISE[k] + ' après suppression dans OBC.'; if (e2.fait) { for (let j = (k === 7 ? 1 : k); j <= 10; j++) delete e2.fait[j]; } delete e2.t_save; delete e2.cliques; delete e2.verifErr; delete e2.sous; delete e2.origineEssayee; delete e2.usineEssayee; ecrireEtat(e2); afficherEtat(); boucle(); return true;
    } catch (err) { const e3 = lireEtat() || e; if (auto) { journal(e3, 'Reprise automatique : ' + (err && err.message || err)); ecrireEtat(e3); return false; } e3.erreur = 'Reprise : ' + (err && err.message || err); ecrireEtat(e3); afficherEtat(); }
  }
  const refaireDepuisPesee = () => refaireDepuis(9);

  // ---------- contrôle / correction de la récolte des pesées déjà enregistrées ----------
  // La récolte (PRINCIPALE / INTERMEDIAIRE) est une case de la pesée. Les pesées saisies avant la version 0.3.3 l'ont vide : on les repère puis, après confirmation, on la renseigne (modification, jamais suppression).
  async function controleRecoltePesees(btn) {
    alert('Désactivé pour l\'instant : la récolte d\'une pesée est affichée par JavaScript dans OBC, Noah ne peut pas la lire de façon fiable. Contrôle en cours avec Nabi.'); return;
    const lib = btn.textContent; const maj = (t) => { btn.textContent = t; };
    try {
      maj('🌾 Lecture de la liste…');
      const liste = lignesTable(await getHtml('/AgroAchatPeseeBrousse/Index?pageSize=500')).filter((l) => /26\s*-\s*27/.test(l.c[2] || '') && l.tr.querySelector('a[href*="/Edit/"]'));
      const sans = []; let fait = 0; let i = 0;
      const lire = async () => { while (i < liste.length) { const l = liste[i++]; try { const ed = await getHtml(l.tr.querySelector('a[href*="/Edit/"]').getAttribute('href').split('?')[0]); const so = ed.getElementById('txtcampagne_recolte_idEdit'); const o = so && so.selectedOptions[0]; if (!o || !o.value) sans.push({ l, num: l.c[4], date: l.c[3] }); } catch (er) { sans.push({ l, num: l.c[4], date: l.c[3], err: true }); } fait++; maj('🌾 Contrôle ' + fait + '/' + liste.length); } };
      await Promise.all([lire(), lire(), lire(), lire()]);
      const mois = (d) => { const m = String(d || '').match(/\d{4}\s*-\s*\d+\s+([a-zéû.]+)/i); const t = m ? m[1].toLowerCase() : ''; return ['janv', 'févr', 'fevr', 'mars', 'avr', 'mai', 'juin', 'juil', 'août', 'aout', 'sept', 'oct', 'nov', 'déc', 'dec'].findIndex((x) => t.startsWith(x)); };
      const ok = sans.filter((x) => !x.err && x.l.c[5] !== '0'), zero = sans.filter((x) => x.l.c[5] === '0'), inconnus = sans.filter((x) => x.err);
      if (!sans.length) { alert('Récolte renseignée sur les ' + liste.length + ' pesées de la campagne 26-27. Rien à corriger.'); return; }
      if (!confirm(liste.length + ' pesées contrôlées (campagne 26-27) : ' + sans.length + ' SANS récolte.\n' + (zero.length ? '- ' + zero.length + ' à poids zéro (à refaire, non touchées) : ' + zero.map((x) => x.num).join(', ') + '\n' : '') + (inconnus.length ? '- ' + inconnus.length + ' illisibles (non touchées)\n' : '') + '\nRenseigner la récolte PRINCIPALE sur ' + ok.length + ' pesées (modification, pas de suppression) ?\nLa 1re pesée sert de test : si autre chose qu\'elle change, tout s\'arrête.')) return;
      const snap = (doc) => { const o = {}; doc.querySelectorAll('#AgroAchatPeseeBrousse input, input, select, textarea').forEach((el) => { if (el.name && !/token|recolte|lastupdated|updated_on|modif/i.test(el.name)) o[el.name] = el.tagName === 'SELECT' ? ((el.selectedOptions[0] || {}).text || '') : el.value; }); return o; };
      let corriges = 0; const rates = [];
      for (const x of ok) {
        maj('🌾 Correction ' + (corriges + 1) + '/' + ok.length);
        try {
          const url = x.l.tr.querySelector('a[href*="/Edit/"]').getAttribute('href').split('?')[0];
          const doc = await getHtml(url); const sel = doc.getElementById('txtcampagne_recolte_idEdit'); const camp = doc.getElementById('txtcampagne_idEdit'); const form = sel && sel.closest('form');
          if (!form) throw new Error('formulaire introuvable');
          const rs = await getJson('/AppMethods1/LoadAgroRecoltesByCampagneId?CampagneId=' + encodeURIComponent(camp.value || (camp.selectedOptions[0] || {}).value));
          const pr = rs.find((r) => /^PRINCIPALE/i.test(jsonTxt(r))); if (!pr) throw new Error('récolte PRINCIPALE absente');
          const avant = snap(doc);
          sel.innerHTML = '<option value="' + jsonVal(pr) + '" selected>' + jsonTxt(pr) + '</option>'; sel.value = jsonVal(pr);
          const corps = new URLSearchParams(); new FormData(form).forEach((v, k) => { if (typeof v === 'string') corps.append(k, v); });
          const r = await fetch(form.getAttribute('action'), { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }, body: corps.toString() });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          const texteRep = await r.text().catch(() => '');
          const apres = await getHtml(url); const s2 = apres.getElementById('txtcampagne_recolte_idEdit'); const o2 = s2 && s2.selectedOptions[0];
          const diff = Object.keys(avant).filter((k) => snap(apres)[k] !== avant[k]);
          if (diff.length) throw new Error('STOP : ' + diff.length + ' autre(s) champ(s) ont changé (' + diff.slice(0, 4).join(', ') + ')');
          if (!o2 || !o2.value) throw new Error('STOP : OBC a refusé la modification (récolte toujours vide). Réponse d\'OBC : « ' + texteRep.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) + ' »');
          corriges++;
        } catch (er) { rates.push(x.num + ' : ' + (er && er.message || er)); if (/^STOP/.test(String(er && er.message))) break; }
      }
      alert('Récolte renseignée sur ' + corriges + ' pesée(s).' + (rates.length ? '\nÀ vérifier :\n' + rates.join('\n') : '') + (zero.length ? '\nÀ refaire (poids zéro) : ' + zero.map((x) => x.num).join(', ') : ''));
    } catch (err) { alert('Contrôle récolte : ' + (err && err.message || err)); }
    finally { btn.textContent = lib; }
  }

  // ---------- contrôle d'un connaissement déjà saisi : OBC relu et comparé à ORIGEN ----------
  // Renvoie la liste des anomalies [{maillon, etape, champ, attendu, trouve}] ; vide = tout est conforme.
  async function controleLot(lot) {
    const an = []; const e = { lot };
    const nb = (x) => { const v = Number(String(x == null ? '' : x).replace(/[\s  ]/g, '').replace(',', '.')); return isFinite(v) ? v : NaN; };
    const ajout = (maillon, etape, champ, attendu, trouve) => an.push({ maillon, etape, champ, attendu, trouve });
    const recolteDe = async (ligne) => { const a = ligne.tr.querySelector('a[href*="/Edit/"]'); if (!a) return null; const ed = await getHtml(a.getAttribute('href').split('?')[0]); const so = ed.getElementById('txtcampagne_recolte_idEdit'); const o = so && so.selectedOptions[0]; return { texte: o && o.value ? o.text.trim() : '', ed }; };
    const rec = String(lot.campagne && lot.campagne.recolte || 'PRINCIPALE').toUpperCase();
    // Données livraison (connaissement usine)
    const us = await existeUsine(e);
    if (!us || us.illisible) ajout('Données livraison', 8, 'enregistrement', 'présent', 'absent');
    /* récolte des données livraison : le formulaire de modification d'OBC n'affiche aucune valeur de liste (campagne, récolte, fournisseur… tous vides à l'écran même quand ils sont enregistrés) — contrôle impossible par lecture, retiré le 16/11/2026 (66 fausses anomalies le 12/11) */
    // Pesée
    const p = lot.pesee || {}; const pe = await existePesee(e);
    if (!pe || pe.illisible) ajout('Pesée', 9, 'enregistrement', 'présent', 'absent');
    else {
      const brutA = Math.round((nb(p.poids_entree) - nb(p.poids_sortie)) * 100) / 100, livreA = Math.round((brutA - nb(p.tare_sacs)) * 100) / 100, payeA = Number(p.poids_net_paye_attendu) || NaN;
      [['poids brut', 5, brutA], ['poids net livré', 8, livreA], ['poids net payé', 10, payeA]].forEach(([nom, i, att]) => { const v = nb(pe.c[i]); if (!(v > 0) || (isFinite(att) && Math.abs(v - att) > 0.5)) ajout('Pesée', 9, nom, att, pe.c[i]); });
      if (nb(pe.c[6]) !== nb(p.sacs_acceptes)) ajout('Pesée', 9, 'sacs acceptés', p.sacs_acceptes, pe.c[6]);
      const r = await recolteDe(pe); /* récolte de la pesée : OBC l'affiche par JavaScript, illisible par lecture simple — non contrôlée */
      if (r && r.ed) { const g = (id) => { const el = r.ed.getElementById(id); return el ? nb(el.value) : NaN; }; if (g('txtpesee_brousse_poids_entreeEdit') !== nb(p.poids_entree)) ajout('Pesée', 9, 'poids entrée', p.poids_entree, g('txtpesee_brousse_poids_entreeEdit')); if (g('txtpesee_brousse_poids_sortieEdit') !== nb(p.poids_sortie)) ajout('Pesée', 9, 'poids sortie', p.poids_sortie, g('txtpesee_brousse_poids_sortieEdit')); }
    }
    // Bordereau de réception
    const b = lot.bordereau || {}; const bo = await existeBordereau(e);
    if (!bo || bo.illisible) ajout('Bordereau', 10, 'enregistrement', 'présent', 'absent');
    else {
      // Le net à payer est la colonne 26 de la liste (« MONTANT NET »). Depuis le 02/12/2026 OBC a ajouté 4 colonnes APRÈS lui (Validation, Transmis DGI, Date, N° DGI) : lire la DERNIÈRE colonne donnait une case vide et de faux échecs.
      const brutNet = bo.c.length > 27 ? bo.c[26] : bo.c[bo.c.length - 1]; const net = nb(brutNet);
      if (String(brutNet || '').trim() !== '' && b.net_attendu != null && !(Math.abs(net - Number(b.net_attendu)) < 0.5)) { const bicM = (Number(String(b.pu_bic == null ? 0 : b.pu_bic).replace(',', '.')) || 0) * (Number(lot.pesee && lot.pesee.poids_net_paye_attendu) || 0);
        const sansBic = bicM > 0 && Math.abs((net - Number(b.net_attendu)) - bicM) < 1;   // l'écart est exactement la retenue BIC : OBC ne l'a pas appliquée
        ajout('Bordereau', 10, sansBic ? 'net à payer — OBC n\'a PAS retenu le BIC (' + Math.round(bicM).toLocaleString('fr-FR') + ' F) : coopérative exonérée dans OBC ?' : 'net à payer' + (() => { const kg = Number(lot.pesee && lot.pesee.poids_net_paye_attendu) || 0; return kg > 0 ? ' (écart de ' + (Math.round(((net - Number(b.net_attendu)) / kg) * 100) / 100).toLocaleString('fr-FR') + ' F par kg payé)' : ''; })(), b.net_attendu, brutNet); }
    }
    // Écart d'arrondi toléré (≤ 1 kg ou 1 sac) sur le net livré / les sacs acceptés / la tare, UNIQUEMENT si le net payé et le bordereau sont exacts :
    // OBC recalcule la tare par sac et peut décaler de 1 ; ce qui est payé (net payé, bordereau) reste identique à ORIGEN.
    const MIN = ['poids net livré', 'sacs acceptés'];
    const dur = an.filter((a) => !(MIN.includes(a.champ) && Math.abs(nb(a.attendu) - nb(a.trouve)) <= 1));
    const mineurs = an.filter((a) => !dur.includes(a));
    if (!dur.length && mineurs.length) { const res = []; res.mineurs = mineurs; return res; }
    an.mineurs = [];
    return an;
  }
  async function controlerLesSaisis(btn, auto) {
    const lib = btn.textContent; let n = 0, bad = 0, ignores = 0;
    try {
      for (let tour = 0; tour < 25; tour++) {
        const r = await api('a_controler', { max: 10 }); const lots = r.lots || []; if (!lots.length) break;
        for (const x of lots) {
          btn.textContent = '🔎 Contrôle ' + x.connaissement + ' (' + (n + 1) + ')…';
          let an; try { an = await controleLot(x.lot); } catch (er) { if (auto) { ignores++; continue; } /* relève automatique : une lecture ratée d'OBC n'est jamais enregistrée comme anomalie */ an = [{ maillon: 'Lecture OBC', etape: 1, champ: 'erreur', attendu: '', trouve: String(er && er.message || er).slice(0, 120) }]; }
          await api('controle', { achat_id: x.achat_id, anomalies: an, mineurs: an.mineurs || [] }); n++; if (an.length) bad++;
        }
      }
      if (auto) journalGeneral('Relève automatique de ' + new Date().toLocaleTimeString('fr-FR') + ' : ' + n + ' relu(s), ' + bad + ' anomalie(s), ' + ignores + ' lecture(s) ratée(s) ignorée(s)');
      else alert('Contrôle terminé : ' + n + ' connaissement(s) relu(s) dans OBC, ' + bad + ' avec anomalie(s). Résultat dans ORIGEN › Saisie OBC.');
    } catch (err) { if (auto) journalGeneral('Relève automatique : ' + (err && err.message || err)); else alert('Contrôle : ' + (err && err.message || err)); } finally { btn.textContent = lib; }
  }

  // ---------- boucle ----------
  let enCours = false;
  // Quand Noah reprend à une étape tardive (« Refaire à partir de… », reprise de la file), les étapes 1 à 7 ne sont pas rejouées : le fournisseur et le transporteur trouvés par elles manquaient, et les données livraison étaient enregistrées SANS fournisseur ni transporteur (« -- » dans « Détails pesée »). On les retrouve ici avant toute étape à partir de la livraison.
  async function retablirIds(e) {
    if (e.etape < 8) return;
    if (!e.ids) e.ids = {};
    if (!e.ids.fournisseur_id) {
      const r = await trouverFournisseur(e.lot);
      if (!r) throw new Error('Coopérative ' + (e.lot.cooperative && e.lot.cooperative.sigle) + ' introuvable dans OBC : reprends depuis le début (étapes 1 à 7)');
      e.ids.fournisseur_id = r.id; e.ids.fournisseur_nom = r.code; journal(e, 'Reprise : coopérative retrouvée dans OBC : ' + r.code + ' (id ' + r.id + ')');
    }
    if (!e.ids.transporteur_nom && !e.ids.transporteur_nouveau && e.lot.transporteur && e.lot.transporteur.nom) {
      const ch = choisirTransporteur(e.lot, await listerTransporteurs(motTransporteur(e.lot.transporteur.nom)));
      if (!ch.existant) throw new Error('Transporteur « ' + e.lot.transporteur.nom + ' » introuvable dans OBC : reprends depuis le début (étapes 1 à 7)');
      e.ids.transporteur_nom = ch.existant.nom; journal(e, 'Reprise : transporteur retrouvé dans OBC : ' + ch.existant.nom);
    }
    ecrireEtat(e);
  }
  const lancerEtape = async (e) => { await retablirIds(e); return EXEC[e.etape - 1](e); };
  async function boucle() {
    if (enCours) return; enCours = true;
    try {
      veille.demarrer();
      // Une correction en masse (🔧 Correction) est en cours : elle a priorité sur tout lot normal tant qu'elle n'est pas finie.
      const corr = lireCorr();
      if (corr) {
        const def = CORRECTIONS[corr.probleme];
        if (!def) { effacerCorr(); }
        else if (!connecte()) { return; } // le filet de sécurité (12 s) relancera après reconnexion
        else if (new RegExp('^' + def.url.split('?')[0]).test(location.pathname)) { await traiterCorrection(); return; }
        else { location.href = def.url; return; }
      }
      let e = lireEtat();
      // État local corrompu ou orphelin (ex. lot laissé sans son « lot » complet) : au lieu de planter en silence
      // sur e.lot.connaissement plus bas (et de bloquer la file pour toujours), on l'efface et on repart à zéro.
      if (e && (!e.lot || !e.lot.connaissement)) { effacerEtat(); e = null; }
      if ((!e || e.statut === 'termine') && fileActive()) { if (!(await suivantFile())) return; e = lireEtat(); }
      if (!e || e.pause || e.statut === 'termine') return;
      if (!connecte()) { e.erreur = 'Connecte-toi à OBC, puis « Continuer ».'; ecrireEtat(e); afficherEtat(); return; }
      for (let garde = 0; garde < 25; garde++) {
        e = lireEtat(); if (!e || e.pause) return;
        if (e.etape > NB_ETAPES) {
          if (e.enFile) { await finLotFile(e); return; }
          try { const r = await existeBordereau(e); const lien = r && r.tr && r.tr.querySelector('a[href*="RptAgroAchatBordereauReceptionViewer"]'); if (lien) e.urlImpression = lien.getAttribute('href'); } catch (er) { /* lien facultatif */ } e.statut = 'termine'; e.note = 'Dans ORIGEN, sous cette livraison, clique « déjà saisi » pour la marquer OBC ✓ (n° de bordereau : ' + (e.lot.bordereau && e.lot.bordereau.numero || '') + ').'; ecrireEtat(e); afficherEtat(); if (e.lot && e.lot.achat_id && !e.imprime) { e.imprime = true; ecrireEtat(e); setTimeout(() => { location.href = ORIGEN_URL + '#bordereau=' + encodeURIComponent(e.lot.achat_id); }, 2000); } return; }
        if (e.statut === 'attente_enregistrement') {
          // le formulaire est rempli et enregistré (par le robot ou par l'utilisateur) : on vérifie toutes les 4 s
          let res;
          try { res = await avecDelai(lancerEtape(e), 150000, ETAPES[e.etape - 1]); }
          catch (err) {
            const msg = err && err.message ? err.message : String(err);
            e.verifErr = (e.verifErr || 0) + 1;
            if (e.enFile && e.verifErr >= 8) { await echecLot(e, msg); return; }
            e.erreur = ETAPES[e.etape - 1] + ' (vérification) : ' + msg; ecrireEtat(e); afficherEtat(); dormir(8000).then(boucle); return;
          }
          if (e.erreur) { e.erreur = null; }
          if (res === 'suivant') { e.statut = 'a_faire'; e.note = ''; e.etape++; delete e.t_save; delete e.cliques; delete e.verifErr; ecrireEtat(e); afficherEtat(); continue; }
          { const ee = lireEtat();
            // Refus d'OBC propre au COMPTE (workflow des bordereaux : utilisateur non habilité / inactif / en sommeil) : ce n'est pas la faute du camion, et les suivants échoueront pareil.
            // On arrête la file tout de suite et on remet le camion en attente (au lieu de marquer des échecs en série).
            if (ee && ee.erreurBoite && /workflow[\s\S]*(habilit|inactif|sommeil)/i.test(ee.erreurBoite)) {
              const f = lireFile(); f.actif = false; f.erreurApi = 'OBC refuse tout enregistrement de bordereau : « ' + ee.erreurBoite + ' » C\'est un réglage d\'OBC (workflow des bordereaux de réception / habilitation de l\'utilisateur), pas un problème de camion. À faire régler dans OBC par l\'administrateur, puis « Lancer la file ».'; ecrireFile(f);
              try { await api('liberer'); } catch (er) { /* le prochain « Lancer la file » libère de toute façon */ }
              effacerEtat(); afficherEtat(); afficherFile(); return;
            }
            if (ee && ee.erreurBoite) { await echecLot(ee, 'OBC a refusé l\'enregistrement : « ' + ee.erreurBoite + ' »'); return; } }
          if (e.enFile && e.t_save && lireFile().auto !== false) {
            const ecoule = Date.now() - e.t_save;
            if (ecoule > 90000) { await echecLot(e, 'enregistrement automatique sans effet après 90 s. ' + erreurVisible()); return; }
            if (ecoule > 30000 && (e.cliques || 0) < 2) { const b = boutonEnregistrer(e.etape); if (b && !b.disabled) { e.cliques = (e.cliques || 0) + 1; ecrireEtat(e); journal(e, 'Nouvel essai d\'enregistrement'); b.click(); confirmerBoite(); } }
          }
          ecrireEtat(e); afficherEtat(); dormir(e && e.enFile ? 1500 : 4000).then(boucle); return;
        }
        if (e.statut === 'verifier') e.statut = 'a_faire';
        // Tout premier élément de la chaîne : l'origine du camion existe-t-elle dans OBC ? Sinon on la crée, puis on enchaîne.
        if (e.enFile && e.etape === 1 && !e.sous && !(e.usinesOk && e.origineOk)) {
          const nomO = String(e.lot.connaissement.origine || '').trim();
          if (!e.usinesOk && usinesManquantes(e).length) { e.sous = 'usine'; e.preEtape = true; }
          else {
            e.usinesOk = true;
            if (!nomO || memoOrigines().includes(N(nomO))) { e.origineOk = true; e.preEtape = false; } else { e.sous = 'origine'; e.preEtape = true; }
          }
          ecrireEtat(e);
        }
        if (e.sous) {
          try { const r = await sousEtapeOrigine(e); if (r === 'navigation') return; continue; }
          catch (err) {
            const msg = err && err.message ? err.message : String(err);
            if (e.enFile && incidentOBC(msg) && (e.retriesInc || 0) < DELAIS_INCIDENT.length) { const d = DELAIS_INCIDENT[e.retriesInc || 0]; e.retriesInc = (e.retriesInc || 0) + 1; journal(e, 'Refus passager d\'OBC (' + e.retriesInc + '/' + DELAIS_INCIDENT.length + '), même étape reprise dans ' + Math.round(d / 1000) + ' s : ' + msg); dormir(d).then(boucle); return; }
            if (e.enFile) { if (transitoire(msg) && (e.retries || 0) < maxEssais(msg)) { e.retries = (e.retries || 0) + 1; journal(e, 'Erreur passagère, nouvel essai dans 20 s : ' + msg); dormir(20000).then(boucle); return; } e.etape = e.etape; await echecLot(e, (e.sous === 'usine' ? 'usine : ' : 'origine : ') + msg); return; }
            e.erreur = 'Origine : ' + msg; journal(e, 'Erreur : ' + e.erreur); return;
          }
        }
        e.erreur = null; ecrireEtat(e); afficherEtat();
        let res;
        if (e.dernierDebut !== e.etape + '@' + location.pathname) { e.dernierDebut = e.etape + '@' + location.pathname; journal(e, 'Étape ' + e.etape + ' (' + ETAPES[e.etape - 1] + ') : début sur ' + location.pathname); }
        try { res = await avecDelai(lancerEtape(e), 150000, ETAPES[e.etape - 1]); }
        catch (err) {
          const msg = err && err.message ? err.message : String(err);
          if (e.enFile) {
            if (incidentOBC(msg) && (e.retriesInc || 0) < DELAIS_INCIDENT.length) { const d = DELAIS_INCIDENT[e.retriesInc || 0]; e.retriesInc = (e.retriesInc || 0) + 1; e.erreur = null; journal(e, ETAPES[e.etape - 1] + ' : refus passager d\'OBC (' + e.retriesInc + '/' + DELAIS_INCIDENT.length + '), même étape reprise dans ' + Math.round(d / 1000) + ' s : ' + msg); dormir(d).then(boucle); return; }
            if (transitoire(msg) && (e.retries || 0) < maxEssais(msg)) { e.retries = (e.retries || 0) + 1; e.erreur = ETAPES[e.etape - 1] + ' : ' + msg; journal(e, 'Erreur passagère, nouvel essai dans 20 s : ' + msg); dormir(20000).then(boucle); return; }
            await echecLot(e, msg); return;
          }
          e.erreur = ETAPES[e.etape - 1] + ' : ' + msg; journal(e, 'Erreur : ' + e.erreur); return;
        }
        if (res === 'suivant') { e.statut = 'a_faire'; e.etape++; e.note = ''; e.reEnreg = 0; ecrireEtat(e); afficherEtat(); continue; }
        if (res === 'rempli') {
          e.statut = 'attente_enregistrement'; journal(e, ETAPES[e.etape - 1] + ' : formulaire rempli' + (e.enFile && lireFile().auto !== false ? '' : ', en attente d\'Enregistrer'));
          if (e.enFile && lireFile().auto !== false) { if (!(await enregistrerAuto(e))) return; }
          dormir(e && e.enFile ? 1500 : 4000).then(boucle); return;
        }
        if (res === 'navigation') return;          // la page change : le script reprend au chargement
        if (res === 'stop') { ecrireEtat(e); afficherEtat(); return; }
        if (res === 'attendre') { ecrireEtat(e); afficherEtat(); dormir(e && e.enFile ? 1500 : 4000).then(boucle); return; }
      }
    } finally { enCours = false; }
  }

  // Page d'impression du bordereau (ouverte par le robot avec #origen-imprimer) : clique « Actions » puis « Imprimer le rapport » ; l'utilisateur prend ensuite la main.
  if (/RptAgroAchatBordereauReceptionViewer/.test(location.pathname) && location.hash === '#origen-imprimer') {
    let essais = 0;
    const t = setInterval(() => {
      const menu = document.getElementById('dropdownMenu1'), imp = document.getElementById('printBtn');
      if (++essais > 60) { clearInterval(t); return; }
      if (!menu || !imp) return;
      clearInterval(t);
      history.replaceState(null, '', location.pathname + location.search);
      setTimeout(() => { try { menu.click(); } catch (er) { /* ignoré */ } setTimeout(() => imp.click(), 400); }, 2500);
    }, 1000);
    return;
  }
  creerPanneau();
  dormir(1200).then(boucle);
  // Relance de sécurité : si la boucle s'est arrêtée sans raison (changement de page d'OBC, relance perdue), elle repart toute seule.
  // Elle ne relance jamais un lot en pause, terminé ou en erreur affichée (là, c'est toi qui décides avec « Continuer »).
  // 0.4.91 : reprise AUTOMATIQUE après une pause « session OBC expirée » : toutes les 12 s, si la file est en pause pour cette raison depuis au moins 2 min, que la page est connectée
  // et qu'une lecture OBC légère réussit (HTTP 200), la file repart seule (6 reprises automatiques au plus par lancement, pour ne jamais tourner en boucle).
  let sondeSession = false;
  setInterval(() => {
    try {
      const ff = lireFile(); if (!ff.actif || !ff.pause || !ff.pauseSession || enCours || sondeSession || !connecte()) return;
      if (Date.now() - (ff.pauseLe || 0) < 120000 || (ff.reprisesAuto || 0) >= 6) return;
      sondeSession = true;
      getHtml('/Fournisseur/Index?pageSize=1').then(() => {
        const g = lireFile(); if (!g.actif || !g.pause || !g.pauseSession) return;
        g.pause = false; g.pauseSession = false; g.reprisesAuto = (g.reprisesAuto || 0) + 1; g.dernier = 'Session OBC retrouvée : la file reprend toute seule (reprise automatique ' + g.reprisesAuto + '/6).'; ecrireFile(g); afficherFile(); boucle();
      }).catch(() => { const g = lireFile(); g.pauseLe = Date.now(); ecrireFile(g); }).finally(() => { sondeSession = false; });
    } catch (er) { /* ignoré */ }
  }, 12000);
  setInterval(() => {
    try {
      if (enCours) return;
      const e = lireEtat(); const corr = lireCorr();
      if (!e && !corr) return;
      if (e && (e.pause || e.erreur || e.statut === 'termine')) return;
      if (document.hidden && !(e && e.enFile) && !corr) return;
      boucle();
    } catch (er) { /* ignoré */ }
  }, 12000);

  // ---------- relève quotidienne d'OBC (16 h) : relit les connaissements saisis et renvoie le résultat à ORIGEN ----------
  function journalGeneral(t) { try { console.log('[Noah] ' + t); localStorage.setItem('origen_obc_releve_note', t); } catch (er) { /* ignoré */ } }
  let releveEnCours = false;
  async function releveQuotidienne() {
    if (releveEnCours) return;
    try {
      const d = new Date(); const jour = d.toISOString().slice(0, 10);
      if (d.getHours() < 16 || d.getHours() >= 22) return;
      if (localStorage.getItem('origen_obc_releve_jour') === jour) return;
      if (!lireFile().token) return;
      if (enCours) return; const e = lireEtat(); if (e && e.lot && e.statut !== 'termine') return; // un lot est en cours : on attend
      releveEnCours = true; localStorage.setItem('origen_obc_releve_jour', jour);
      await controlerLesSaisis({ textContent: '' }, true);
    } catch (er) { /* ignoré */ } finally { releveEnCours = false; }
  }
  setInterval(releveQuotidienne, 60000);

  // 30/11/2026 : après l'enregistrement du bordereau, OBC ouvre la fenêtre « Comptabilisation de l'opération » (journal ACH, débit/crédit).
  // Quand Noah enregistre automatiquement un lot, il la ferme tout seul (bouton « Fermer ») : sinon elle reste ouverte et il faut cliquer à la main.
  // Rien d'autre n'est touché ; seule cette fenêtre-là est fermée, et seulement si « Enregistrer automatiquement » est coché et qu'un lot de Noah est en cours ou terminé.
  let comptaFermeeLe = 0, comptaDiagLe = 0;
  const visibleEl = (x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(x).visibility !== 'hidden' && getComputedStyle(x).display !== 'none'; };
  setInterval(() => {
    try {
      const auto = document.getElementById('oo-auto'); if (!auto || !auto.checked) return;
      if (Date.now() - comptaFermeeLe < 2500) return;
      // La fenêtre d'OBC est en position « fixed » : on ne peut pas se fier à offsetParent (toujours nul dans ce cas). On cherche son TITRE visible, puis la fenêtre qui le contient.
      const titre = [...document.querySelectorAll('.modal-title, .modal-header, h1, h2, h3, h4, h5, h6, span, div')].filter((x) => x.children.length < 4 && /Comptabilisation de l.op[ée]ration/i.test(String(x.textContent || '').trim()) && String(x.textContent || '').trim().length < 60 && visibleEl(x)).pop();   // le plus profond (le titre lui-même)
      if (!titre) return;
      const e = lireEtat();
      const fen = titre.closest('.modal, .modal-dialog, [role=dialog], .bootbox, .swal2-popup, .ui-dialog');
      if (!fen) {
        if (e && Date.now() - comptaDiagLe > 30000) { comptaDiagLe = Date.now(); const chaine = []; for (let n = titre, i = 0; n && i < 6; n = n.parentElement, i++) chaine.push(n.tagName.toLowerCase() + (n.className ? '.' + String(n.className).trim().split(/\s+/).slice(0, 3).join('.') : '')); journal(e, 'Fenêtre « Comptabilisation » vue mais sa fenêtre est introuvable (' + chaine.join(' < ') + ')'); }
        return;
      }
      // Bouton « Fermer » DANS cette fenêtre uniquement (le formulaire derrière a aussi un bouton « Fermer » : on n'y touche pas).
      const b = [...fen.querySelectorAll('button, a, input[type=button]')].find((x) => /fermer|close/i.test(String(x.textContent || x.value || '')) && visibleEl(x));
      if (!b) {
        if (e && Date.now() - comptaDiagLe > 30000) { comptaDiagLe = Date.now(); journal(e, 'Fenêtre « Comptabilisation » vue mais bouton « Fermer » introuvable dans la fenêtre'); }
        return;
      }
      comptaFermeeLe = Date.now(); b.click();
      if (e) journal(e, 'Fenêtre « Comptabilisation de l\'opération » fermée automatiquement');
    } catch (er) { /* ignoré */ }
  }, 800);
  // 0.4.92 : au chargement de la page, retire de la liste d'échecs ceux qu'ORIGEN ne considère plus en échec
  setTimeout(() => { try { if (lireFile().token) nettoyerEchecsLocaux().then((n) => { if (n) afficherFile(); }); } catch (er) { /* ignoré */ } }, 6000);
})();
