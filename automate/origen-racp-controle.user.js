// ==UserScript==
// @name         Elijah — contrôle des déclarations RACP (ORIGEN)
// @namespace    https://nabiouague-cpu.github.io/eco-traca/
// @version      0.3.2
// @description  Lit les transactions affichées dans MultiTrace (RACP), ouvre leur détail et les compare avec ORIGEN selon le guide de déclaration (poids net payé, prime, code RA, camion/remorque, dates, pièces jointes, doublons) et dit quelles lignes valider. Lecture seule : ne clique jamais sur Confirmer/Rejeter.
// @author       ECORIGINE — ORIGEN
// @match        https://portal.ra.org/*
// @updateURL    https://nabiouague-cpu.github.io/eco-traca/automate/origen-racp-controle.user.js
// @downloadURL  https://nabiouague-cpu.github.io/eco-traca/automate/origen-racp-controle.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      sfjvtwzrnzjvyhfqxswm.supabase.co
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  const VERSION = '0.3.2';
  const API = 'https://sfjvtwzrnzjvyhfqxswm.supabase.co/functions/v1/multitrace-controle';
  const PRIME_USD_TONNE = 121.06, PRIME_FCFA_KG = 70;  // prime = 121,06 USD/tonne (= 70 F/kg au cours du 01/10/2026) — vérifié sur RACP : 42 073 kg → 5 093,36 USD
  const TOLERANCE_KG = 1;                              // écart d'arrondi accepté (le poids net payé est exact, RACP arrondit parfois d'1 kg)

  const N = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  const num = (s) => { const v = parseFloat(String(s || '').replace(/[\s ]/g, '').replace(/,/g, '')); return isNaN(v) ? 0 : v; };
  const fmt = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const usd = (kg) => Math.round(kg * PRIME_USD_TONNE / 1000 * 100) / 100;
  const EST_CONNAISSEMENT = /^SC\d{5,7}-\d{4}-\d+-\d+$/i;

  // ---------- LOGIQUE (pure, testable) ----------
  // lignes : [{ id, activite, statut, de, refVendeur, vers, refAcheteur, rapportePar, sousProduit, volume, date }]
  // camions : camions d'ORIGEN (action « camions »)
  // Retourne { verdicts: { id: {niveau, raisons[], usd} }, groupes: { connaissement: {...} } }
  // niveau : 'ok' (valider) · 'arrondi' (valider, écart d'1 kg) · 'examiner' · 'erreur' · 'hors' (pas un camion) · 'clos' (annulé / rejeté / retiré)
  function evaluer(lignes, camions) {
    const parConn = {}; (camions || []).forEach((c) => { (parConn[c.connaissement] = parConn[c.connaissement] || []).push(c); });
    const actifs = ['A confirmer', 'Confirmé'];
    const groupes = {};
    lignes.forEach((l) => {
      if (!EST_CONNAISSEMENT.test(l.refVendeur || '')) return;
      const g = (groupes[l.refVendeur] = groupes[l.refVendeur] || { ventes: [], annulations: 0, net: 0 });
      if (/^Vendre$/i.test(l.activite) && actifs.indexOf(l.statut) >= 0) g.ventes.push(l);
      else if (/Annuler la Transaction/i.test(l.activite) && /^Annulé$/i.test(l.statut)) g.annulations += l.volume;   // volume négatif
    });
    Object.keys(groupes).forEach((k) => { const g = groupes[k]; g.net = g.ventes.reduce((s, x) => s + x.volume, 0) + g.annulations; });

    // remboursements confirmés (sans n° de connaissement) : repérés par coopérative + volume
    const rembs = {}; lignes.forEach((l) => { if (/Remboursement/i.test(l.activite) && /^Confirm/i.test(l.statut)) rembs[N(l.refAcheteur) + '|' + Math.abs(l.volume)] = l.id; });

    const verdicts = {};
    lignes.forEach((l) => {
      const v = (verdicts[l.id] = { niveau: 'hors', raisons: [], usd: null });
      const estCamion = EST_CONNAISSEMENT.test(l.refVendeur || '');
      if (!estCamion) { v.raisons.push(/Remboursement/i.test(l.activite) ? 'Remboursement de volume : hors contrôle des camions' : 'Pas un camion de coopérative (vente de lot à un client ?) : hors contrôle'); return; }
      if (/Annuler la Transaction/i.test(l.activite)) { v.raisons.push(l.statut === 'Annulé' ? 'Annulation passée (comptée dans le net du connaissement)' : 'Annulation « ' + l.statut + ' » : sans effet'); v.niveau = 'clos'; return; }
      if (!/^Vendre$/i.test(l.activite)) { v.raisons.push('Activité « ' + l.activite + ' » : hors contrôle'); return; }
      if (actifs.indexOf(l.statut) < 0) { v.niveau = 'clos'; v.raisons.push('Ligne « ' + l.statut + ' » : rien à valider'); return; }

      const g = groupes[l.refVendeur]; const ori = parConn[l.refVendeur] || [];
      const erreurs = [], examiner = [];
      if (!ori.length) { v.niveau = 'erreur'; v.raisons.push('Connaissement inconnu d’ORIGEN (ou sans poids net payé)'); return; }
      const o = ori[0];
      if (ori.length > 1) examiner.push('ORIGEN a ' + ori.length + ' camions avec ce n° de connaissement');
      // 1. volume : net du connaissement dans RACP (ventes actives − annulations passées) contre poids net payé d'ORIGEN
      const ecart = g.net - o.net;
      let arrondi = false;
      if (Math.abs(ecart) > TOLERANCE_KG) {
        const k = o.net > 0 ? g.net / o.net : 0;
        if (g.ventes.length > 1 && Math.abs(k - Math.round(k)) < 0.01 && Math.round(k) >= 2) erreurs.push('Doublon : ' + g.ventes.length + ' ventes actives (' + fmt(g.net) + ' kg déclarés = ' + Math.round(k) + ' × ORIGEN)');
        else erreurs.push('Volume : RACP ' + fmt(g.net) + ' kg ≠ ORIGEN ' + fmt(o.net) + ' kg net payé (écart ' + (ecart > 0 ? '+' : '') + fmt(ecart) + ' kg)' + conseilTicket(o));
      } else if (Math.abs(ecart) > 0) { arrondi = true; examiner.push('Écart de ' + (ecart > 0 ? '+' : '') + ecart + ' kg (RACP ' + fmt(g.net) + ' / ORIGEN ' + fmt(o.net) + ')' + conseilTicket(o)); }
      else if (g.ventes.length > 1) examiner.push(g.ventes.length + ' ventes pour ce connaissement mais annulation(s) passée(s) : net conforme (' + fmt(g.net) + ' kg)');
      // 2. coopérative
      const acheteurRef = N(l.refAcheteur), nom = N(o.coop), complet = N(o.coop_complet);
      if (nom && acheteurRef && acheteurRef !== nom && complet.indexOf(acheteurRef) < 0 && acheteurRef.indexOf(nom) < 0) erreurs.push('Coopérative : RACP « ' + l.refAcheteur + ' » ≠ ORIGEN « ' + o.coop + ' »');
      // 3. acheteur = ECORIGINE
      if (N(l.vers).indexOf('ECORIGINE') < 0) erreurs.push('Acheteur « ' + l.vers + ' » ≠ ECORIGINE S.A');
      // 4. camion refoulé / pas RA
      if (o.refoulee) erreurs.push('Camion refoulé dans ORIGEN : ne doit pas être déclaré');
      if (o.type_cacao && o.type_cacao !== 'RA') erreurs.push('Type de cacao dans ORIGEN : « ' + o.type_cacao + ' » (pas RA)');
      if (!/cacao/i.test(l.sousProduit || '')) erreurs.push('Produit « ' + l.sousProduit + ' » : pas du cacao');
      // 4 bis. un remboursement de même coopérative et de même volume existe : le camion a peut-être été remboursé
      const rb = rembs[N(l.refAcheteur) + '|' + l.volume]; if (rb) examiner.push('Un remboursement confirmé de ' + fmt(l.volume) + ' kg existe pour cette coopérative (n° ' + rb + ') : vérifier que ce camion n\u2019a pas été remboursé');
      // 5. dates
      if (o.date && l.date && l.date < o.date) examiner.push('Déclaré le ' + l.date + ' avant la livraison du ' + o.date);
      if (o.declaration_ra_le && l.date && o.declaration_ra_le !== l.date) examiner.push('ORIGEN note une déclaration RA le ' + o.declaration_ra_le + ', RACP indique le ' + l.date);
      // résultat
      if (erreurs.length) { v.niveau = 'erreur'; v.raisons = erreurs.concat(examiner); }
      else if (examiner.length) { v.niveau = 'examiner'; v.raisons = examiner; }
      else { v.niveau = 'ok'; v.raisons = ['Conforme à ORIGEN : ' + fmt(o.net) + ' kg net payé, ' + o.coop + ', livraison du ' + o.date]; }
      v.usd = usd(o.net);
    });
    return { verdicts, groupes };
  }

  function manquants(lignes, camionsRA) {
    const presents = {}; lignes.forEach((l) => { if (/^Vendre$/i.test(l.activite) && ['A confirmer', 'Confirmé'].indexOf(l.statut) >= 0) presents[l.refVendeur] = true; });
    return (camionsRA || []).filter((c) => !presents[c.connaissement]);
  }

  // ---------- CONTRÔLE DU DÉTAIL, rubrique par rubrique du GUIDE DE DÉCLARATION ----------
  // d = détail lu dans RACP (parseDetail) ; l = ligne de la liste ; o = camion ORIGEN. Retourne { E: erreurs, X: à examiner, OK: points conformes }
  const sansEsp = (x) => String(x || '').replace(/\s+/g, '').toUpperCase();
  const ACHETEUR_RA = 'RA_00041492109';
  // Le ticket de pesée fait foi (le Conseil peut se tromper ; ORIGEN peut aussi avoir un poids non corrigé)
  function conseilTicket(o) {
    if (o.ticket_net === null || o.ticket_net === undefined) return ' — le ticket de pesée fait foi : à vérifier sur le ticket joint';
    return o.ticket_net === o.net ? ' — ORIGEN = ticket de pesée (' + fmt(o.ticket_net) + ' kg) : le ticket fait foi : la déclaration de la coopérative sur RACP est à corriger' : ' — ORIGEN (' + fmt(o.net) + ' kg) ≠ ticket de pesée (' + fmt(o.ticket_net) + ' kg) : vérifier le ticket joint et corriger ORIGEN si besoin';
  }
  function controleDetail(d, l, o) {
    const E = [], X = [], OK = [];
    const ctrl = (cond, ok, err, mineur) => { if (cond) OK.push(ok); else (mineur ? X : E).push(err); };
    const conn = l.refVendeur;
    ctrl(/^Vendre$/i.test(d.activite), 'Activité : Vendre', 'Activité « ' + d.activite + ' » au lieu de « Vendre »');
    // Détails de la transaction : date de responsabilité = date de pesée (ticket de pesée)
    if (o.pesee_le) ctrl(d.dateResp === o.pesee_le || d.dateResp === o.pesee_p1, 'Date de responsabilité = date de pesée (' + d.dateResp + ')', 'Date de responsabilité ' + d.dateResp + ' ≠ date de pesée ORIGEN ' + o.pesee_le);
    else X.push('Date de pesée absente d’ORIGEN : date de responsabilité non vérifiable');
    // Vendeur
    // Le code RA n'est pas contrôlé (certificats non saisis dans ORIGEN) : on vérifie le NOM de la coopérative
    const noms = [o.fournisseur, o.coop, o.coop_complet].map(N).filter(Boolean);
    const memeNom = (a) => { a = N(a); return !!a && noms.some((n) => n === a || (a.length > 4 && (n.indexOf(a) >= 0 || a.indexOf(n) >= 0))); };
    ctrl(memeNom(d.vendeurNom), 'Nom du vendeur = coopérative (' + d.vendeurNom + ')', 'Nom du vendeur « ' + d.vendeurNom + ' » ≠ coopérative ORIGEN « ' + (o.fournisseur || o.coop) + ' »');
    ctrl(d.vendeurRef === conn, 'Référence vendeur = connaissement', 'Référence vendeur « ' + d.vendeurRef + ' » ≠ connaissement ' + conn);
    ctrl(d.vendeurContrat === conn, 'N° de contrat vendeur = connaissement', 'N° de contrat vendeur « ' + d.vendeurContrat + ' » ≠ connaissement ' + conn);
    // Acheteur
    ctrl(d.acheteurCode === ACHETEUR_RA, 'Code RA acheteur ' + ACHETEUR_RA, 'Code RA acheteur « ' + d.acheteurCode + ' » ≠ ' + ACHETEUR_RA);
    ctrl(N(d.acheteurNom).indexOf('ECORIGINE') >= 0, 'Acheteur : ECORIGINE S.A', 'Acheteur « ' + d.acheteurNom + ' »');
    ctrl(memeNom(d.acheteurRef), 'Référence acheteur = nom de la coopérative', 'Référence acheteur « ' + d.acheteurRef + ' » ≠ nom de la coopérative « ' + o.coop + ' »');
    ctrl(d.acheteurContrat === conn, 'N° de contrat acheteur = connaissement', 'N° de contrat acheteur « ' + d.acheteurContrat + ' » ≠ connaissement ' + conn);
    // Transport
    ctrl(/^CAMION$/i.test(d.transport), 'Transport : CAMION', 'Type de transport « ' + d.transport + ' » au lieu de CAMION');
    if (o.immat_vehicule || o.immat_remorque) { const att = sansEsp(o.immat_vehicule) + '/' + sansEsp(o.immat_remorque); ctrl(sansEsp(d.gscn) === att, 'GSCN = n° camion / n° remorque (' + d.gscn + ')', 'GSCN « ' + d.gscn + ' » ≠ camion/remorque d’ORIGEN « ' + o.immat_vehicule + ' / ' + o.immat_remorque + ' »'); }
    else X.push('Camion/remorque absents d’ORIGEN : GSCN non vérifiable');
    ctrl(d.connaissementC === conn, 'Connaissement (C) = ' + conn, 'Connaissement (C) « ' + d.connaissementC + ' » ≠ ' + conn);
    ctrl(d.dateEnvoi === o.date, 'Date d’envoi = date du connaissement (' + d.dateEnvoi + ')', 'Date d’envoi ' + d.dateEnvoi + ' ≠ date du connaissement ORIGEN ' + o.date);
    // Produit
    ctrl(/^cacao$/i.test(d.produit), 'Produit : Cacao', 'Produit « ' + d.produit + ' » au lieu de Cacao');
    ctrl(/non applicable/i.test(d.variete) && /non applicable/i.test(d.classification), 'Variété et classification : Non applicable', 'Variété « ' + d.variete + ' » / classification « ' + d.classification + ' » : attendu « Non applicable »');
    ctrl(Math.round(d.volume) === o.net, 'Volume commercé = poids net payé (' + fmt(o.net) + ' kg)', 'Volume commercé ' + fmt(d.volume) + ' kg ≠ poids net payé ORIGEN ' + fmt(o.net) + ' kg' + conseilTicket(o));
    if (o.ticket_net !== null && o.ticket_net !== undefined && o.ticket_net !== o.net) E.push('Dans ORIGEN, le poids net payé (' + fmt(o.net) + ' kg) ≠ poids du ticket de pesée (' + fmt(o.ticket_net) + ' kg) : corriger ORIGEN d’abord');
    ctrl(/volume certif/i.test(d.produitLigne) && /s[eé]ch/i.test(d.produitLigne) && /identity preserved/i.test(d.produitLigne), 'Ligne produit : volume certifié, fèves séchées, Identity Preserved', 'Ligne produit « ' + d.produitLigne + ' » ≠ volume certifié / fèves de cacao séchées / Identity Preserved');
    ctrl(/identity preserved|segregated|identit/i.test(d.niveau), 'Niveau de traçabilité : ' + d.niveau, 'Niveau de traçabilité « ' + d.niveau + ' » : attendu Segregated ou Identité Préservée');
    // Empreinte : prime = 121,06 USD/tonne sur le poids net payé
    const attendu = usd(d.volume);
    ctrl(d.premium !== null && Math.abs(d.premium - attendu) <= 0.011, 'Prime ' + d.premium + ' USD = ' + PRIME_USD_TONNE + ' USD/t × ' + fmt(d.volume) + ' kg', 'Prime ' + d.premium + ' USD ≠ attendu ' + attendu.toFixed(2) + ' USD (' + PRIME_USD_TONNE + ' USD/t × ' + fmt(d.volume) + ' kg déclarés)');
    ctrl(d.totalID === 0, 'Total ID (USD) = 0', 'Total ID (USD) = ' + d.totalID + ' au lieu de 0');
    // Pièces jointes : liasse = connaissement + ticket de pesée
    const pj = d.pieces || [];
    // Le ticket de pesée est la pièce sur laquelle on déclare : indispensable. Le connaissement l'accompagne normalement.
    if (!pj.length) E.push('Aucune pièce jointe : il faut au moins le ticket de pesée (idéalement + le connaissement)');
    else {
      const aPes = pj.some((n) => /pes|ticket|bulletin|reception/i.test(n)), aCon = pj.some((n) => /connaiss/i.test(n));
      if (!aPes) E.push('Ticket de pesée non reconnu dans les pièces jointes « ' + pj.join(' ; ') + ' » : à vérifier');
      else OK.push('Ticket de pesée joint' + (aCon ? ' + connaissement' : ' (sans connaissement)') + ' : ' + pj.join(' + '));
    }
    if (d.redevance !== null) OK.push('Redevance de participation : ' + d.redevance + ' USD (calculée par RACP)');
    return { E, X, OK };
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { evaluer, manquants, controleDetail }; }
  if (typeof document === 'undefined') return;

  // ---------- LECTURE DE LA PAGE (OutSystems : tableau « wtTableTransactions ») ----------
  function tableau() { return document.querySelector('table[id$="wtTableTransactions"]'); }
  function lireLignes() {
    const t = tableau(); if (!t) return [];
    const out = [];
    [...t.rows].forEach((r, i) => {
      if (i < 2 || r.cells.length < 13) return;
      const c = r.cells; const txt = (x) => x.textContent.trim().replace(/\s+/g, ' ');
      const div = (x) => { const d = x.querySelector('div'); return d ? d.textContent.trim() : ''; };
      const nomSans = (x) => { const d = div(x); return txt(x).replace(d, '').trim(); };
      const id = txt(c[1]); if (!/^\d+$/.test(id)) return;
      out.push({ tr: r, href: (c[1].querySelector('a') || {}).href || '', id, activite: txt(c[2]), statut: txt(c[3]), de: nomSans(c[4]), refVendeur: div(c[4]), vers: nomSans(c[5]), refAcheteur: div(c[5]), rapportePar: txt(c[6]), sousProduit: txt(c[8]), volume: num(txt(c[10])), date: txt(c[12]) });
    });
    return out;
  }

  // ---------- LECTURE D'UN DÉTAIL DE TRANSACTION (champs en lecture seule, lus dans l'ordre de la page) ----------
  function parseDetail(doc) {
    const champs = [];
    doc.querySelectorAll('input,textarea').forEach((e) => {
      if (['hidden', 'submit', 'button', 'checkbox', 'radio'].indexOf(e.type) >= 0) return;
      const v = e.tagName === 'TEXTAREA' ? e.textContent : (e.getAttribute('value') || '');
      let lab = '', p = e;
      for (let i = 0; i < 5 && p && !lab; i++) { p = p.parentElement; if (!p) break; const x = [...p.querySelectorAll('label,span')].find((y) => !y.contains(e) && y.textContent.trim() && y.textContent.trim().length < 45 && !y.querySelector('input')); if (x) lab = x.textContent.trim(); }
      champs.push({ lab: N(lab.replace(/\*/g, '')), v: String(v).trim().replace(/\s+/g, ' ') });
    });
    const get = (re, n) => { const f = champs.filter((c) => re.test(c.lab)); return f[n || 0] ? f[n || 0].v : ''; };
    const d = {
      dateResp: get(/DATE DE RESPONSABILITE/), statut: get(/^STATUS/), activite: get(/^ACTIVITE/),
      vendeurCode: get(/^MEMBERCODE/, 0), vendeurNom: get(/^NOM$/, 0), vendeurRef: get(/^REFERENCE/, 0), vendeurContrat: get(/CONTRAT/, 0),
      acheteurCode: get(/^MEMBERCODE/, 1), acheteurNom: get(/^NOM$/, 1), acheteurRef: get(/^REFERENCE/, 1), acheteurContrat: get(/CONTRAT/, 1),
      transport: get(/TYPE DE TRANSPORT/), gscn: get(/GSCN/), connaissementC: get(/^CONNAISSEMENT/), dateEnvoi: get(/DATE D ENVOI/),
      produit: get(/^PRODUIT$/, 0), produitLigne: get(/^PRODUIT$/, 1), variete: get(/VARIETE/), classification: get(/CLASSIFICATION/), volume: num(get(/VOLUME COMMERCE/)), niveau: get(/NIVEAU DE TRACABILITE/),
      premium: null, totalID: null, empreinteCode: '', redevance: null, pieces: [],
    };
    [...doc.querySelectorAll('table')].forEach((t) => { if (/PREMIUM/i.test(N(t.rows[0] ? t.rows[0].textContent : '')) && t.rows[1]) { const c = [...t.rows[1].cells].map((x) => x.textContent.trim()); d.empreinteCode = c[0] || ''; d.premium = num(c[2]); d.totalID = num(c[3]); } });
    const m = /USD:\s*([\d.,]+)/.exec(doc.body ? doc.body.textContent : ''); if (m) d.redevance = m[1];
    d.pieces = [...doc.querySelectorAll('a')].map((a) => a.textContent.trim()).filter((x) => /\.(jpe?g|png|gif|pdf|tiff?|docx?|xlsx?)$/i.test(x));
    return d;
  }
  // Lecture seule : on ne télécharge que la page « détail » (GET), jamais Confirmer / Rejeter.
  async function chargerDetail(href) {
    if (!/\/TransactionDetail\.aspx\?/i.test(href || '')) throw new Error('lien de détail introuvable');
    const r = await fetch(href, { credentials: 'include' }); if (!r.ok) throw new Error('RACP HTTP ' + r.status);
    return parseDetail(new DOMParser().parseFromString(await r.text(), 'text/html'));
  }

  // ---------- RÉSEAU ----------
  function appeler(action, data) {
    return new Promise((resolve, reject) => {
      const token = GM_getValue('token', '');
      if (!token) { reject(new Error('Colle d’abord le code de liaison (ORIGEN › Saisie OBC › 🔑 Code de liaison).')); return; }
      GM_xmlhttpRequest({
        method: 'POST', url: API, headers: { 'Content-Type': 'application/json' }, data: JSON.stringify(Object.assign({ token, action }, data || {})),
        onload: (r) => { try { const j = JSON.parse(r.responseText); if (r.status >= 400 || j.erreur) reject(new Error(j.erreur || ('Erreur ' + r.status))); else resolve(j); } catch (e) { reject(new Error('Réponse illisible d’ORIGEN')); } },
        onerror: () => reject(new Error('ORIGEN injoignable (réseau)')), ontimeout: () => reject(new Error('ORIGEN ne répond pas')), timeout: 45000,
      });
    });
  }

  // ---------- PANNEAU ----------
  const COUL = { ok: '#d9f2e0', arrondi: '#e8f5d0', examiner: '#fdebc8', erreur: '#f8d3cf', clos: '#eeeeee', hors: '' };
  const LIB = { ok: '✅ Valider', arrondi: '✅ Valider (arrondi)', examiner: '⚠ À examiner', erreur: '❌ Erreur', clos: '— clos', hors: '· hors contrôle' };
  let dernierRapport = '';
  let dernierControle = null;   // { lignes, ev, parConn } pour le rapport d'anomalies


  // Panneau déplaçable : on le glisse par sa barre verte ; sa place est retenue ; double-clic sur la barre = retour en bas à droite
  function placer(p, x, y) {
    const W = window.innerWidth || 1200, H = window.innerHeight || 800;
    x = Math.max(0, Math.min(x, W - 80)); y = Math.max(0, Math.min(y, H - 40));
    p.style.left = x + 'px'; p.style.top = y + 'px'; p.style.right = 'auto'; p.style.bottom = 'auto'; return { x, y };
  }
  function rendreDeplacable(p) {
    const tete = p.firstElementChild; tete.style.cursor = 'move'; tete.style.userSelect = 'none'; tete.title = 'Glisse pour déplacer · double-clic = remettre en bas à droite';
    try { const pos = JSON.parse(GM_getValue('pos', 'null')); if (pos && typeof pos.x === 'number') placer(p, pos.x, pos.y); } catch (e) { /* ignoré */ }
    tete.addEventListener('mousedown', (ev) => {
      if (ev.target.id === 'or-min') return;
      const r = p.getBoundingClientRect(); const dx = ev.clientX - r.left, dy = ev.clientY - r.top; let pos = null;
      const bouge = (m) => { pos = placer(p, m.clientX - dx, m.clientY - dy); };
      const fin = () => { document.removeEventListener('mousemove', bouge); document.removeEventListener('mouseup', fin); if (pos) { try { GM_setValue('pos', JSON.stringify(pos)); } catch (e) { /* ignoré */ } } };
      document.addEventListener('mousemove', bouge); document.addEventListener('mouseup', fin); ev.preventDefault();
    });
    tete.addEventListener('dblclick', () => { p.style.left = ''; p.style.top = ''; p.style.right = '12px'; p.style.bottom = '12px'; try { GM_setValue('pos', 'null'); } catch (e) { /* ignoré */ } });
  }

  function panneau() {
    if (document.getElementById('origen-racp')) return document.getElementById('origen-racp');
    const p = document.createElement('div'); p.id = 'origen-racp';
    p.style.cssText = 'position:fixed;right:12px;bottom:12px;width:420px;max-height:80vh;min-width:320px;overflow:auto;resize:both;z-index:99999;background:#fff;border:2px solid #0E3B36;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.3);font:12px/1.4 Arial,sans-serif;color:#1E2B29;';
    p.innerHTML = '<div style="background:#0E3B36;color:#fff;padding:8px 10px;font-weight:bold;display:flex;justify-content:space-between;align-items:center"><span>Elijah · contrôle des déclarations RACP <small style="font-weight:normal;opacity:.7">v' + VERSION + '</small></span><span id="or-min" style="cursor:pointer;padding:0 6px">–</span></div>'
      + '<div id="or-corps" style="padding:10px">'
      + '<input id="or-token" placeholder="Code de liaison (ORIGEN › Saisie OBC › 🔑) — une seule fois" style="width:100%;box-sizing:border-box;border:1px solid #cfd8d4;border-radius:6px;padding:5px;margin-bottom:6px;font:12px monospace;display:none">'
      + '<div style="display:flex;gap:6px;flex-wrap:wrap"><button id="or-go" style="flex:1;background:#1F6E5C;color:#fff;border:0;border-radius:6px;padding:7px;cursor:pointer;font-weight:bold">Contrôler les lignes affichées (avec détail)</button>'
      + '<button id="or-man" style="background:#fff;border:1px solid #1F6E5C;color:#1F6E5C;border-radius:6px;padding:7px;cursor:pointer">Camions RA manquants</button>'
      + '<button id="or-rap" style="background:#B8720A;color:#fff;border:0;border-radius:6px;padding:7px;cursor:pointer;font-weight:bold">Rapport d\u2019anomalies (Excel)</button>'
      + '<button id="or-copy" style="background:#fff;border:1px solid #999;border-radius:6px;padding:7px;cursor:pointer">Copier</button></div>'
      + '<div style="margin-top:6px;color:#5B6B68;font-size:11px">Lecture seule : ne clique jamais sur Confirmer ni Rejeter. Astuce : filtre le statut « À confirmer » et affiche 100 lignes.</div>'
      + '<div id="or-res" style="margin-top:8px"></div></div>';
    document.body.appendChild(p);
    p.querySelector('#or-min').onclick = () => { const c = p.querySelector('#or-corps'); c.style.display = c.style.display === 'none' ? '' : 'none'; };
    p.querySelector('#or-go').onclick = controler; p.querySelector('#or-rap').onclick = rapportAnomalies; p.querySelector('#or-man').onclick = chercherManquants;
    p.querySelector('#or-copy').onclick = () => { try { navigator.clipboard.writeText(dernierRapport); p.querySelector('#or-res').insertAdjacentHTML('afterbegin', '<div style="color:#1F6E5C">Rapport copié.</div>'); } catch (e) { /* ignoré */ } };
    rendreDeplacable(p);
    const tok = p.querySelector('#or-token'); if (!GM_getValue('token', '')) tok.style.display = '';
    tok.onchange = () => { GM_setValue('token', tok.value.trim()); tok.style.display = 'none'; };
    return p;
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function dire(h) { panneau().querySelector('#or-res').innerHTML = h; }

  async function controler() {
    const lignes = lireLignes();
    if (!lignes.length) { dire('<b style="color:#b3261e">Aucune transaction trouvée sur cette page.</b> Ouvre MultiTrace › onglet Transaction, puis lance une recherche.'); return; }
    dire('Lecture de ' + lignes.length + ' ligne(s) et comparaison avec ORIGEN…');
    let r; try { r = await appeler('camions', { connaissements: [...new Set(lignes.map((l) => l.refVendeur).filter((x) => EST_CONNAISSEMENT.test(x)))] }); } catch (e) { dire('<b style="color:#b3261e">' + esc(e.message) + '</b>'); panneau().querySelector('#or-token').style.display = ''; return; }
    const ev = evaluer(lignes, r.camions);
    const parConn = {}; (r.camions || []).forEach((c) => { if (!parConn[c.connaissement]) parConn[c.connaissement] = c; });
    // 2e niveau : détail de chaque ligne « A confirmer » (lecture seule), comparé au guide de déclaration et à ORIGEN
    const aVerifier = lignes.filter((l) => l.statut === 'A confirmer' && ['hors', 'clos'].indexOf(ev.verdicts[l.id].niveau) < 0 && parConn[l.refVendeur]);
    let fait = 0, pannes = 0;
    for (const l of aVerifier) {
      dire('Détail des transactions : ' + (++fait) + ' / ' + aVerifier.length + '…');
      const v = ev.verdicts[l.id];
      try {
        const res = controleDetail(await chargerDetail(l.href), l, parConn[l.refVendeur]);
        v.ok = res.OK;
        if (res.E.length) { v.niveau = 'erreur'; const volDetail = res.E.some((e) => /^Volume commercé/.test(e)); v.raisons = res.E.concat(v.raisons.filter((x) => !/^Conforme/.test(x) && !(volDetail && /^(Écart de|Volume :)/.test(x)))); }
        else if (res.X.length || v.niveau !== 'ok') { v.niveau = v.niveau === 'erreur' ? 'erreur' : 'examiner'; v.raisons = v.raisons.filter((x) => !/^Conforme/.test(x)).concat(res.X); }
        else v.raisons = ['Conforme au guide et à ORIGEN (' + res.OK.length + ' points) : ' + fmt(parConn[l.refVendeur].net) + ' kg net payé, prime ' + usd(parConn[l.refVendeur].net).toFixed(2) + ' USD'];
      } catch (e) { pannes++; v.raisons.push('Détail non lu : ' + e.message); if (v.niveau === 'ok') v.niveau = 'examiner'; }
    }
    const cpt = { ok: 0, arrondi: 0, examiner: 0, erreur: 0, clos: 0, hors: 0 }; let volOK = 0;
    lignes.forEach((l) => {
      const v = ev.verdicts[l.id]; cpt[v.niveau]++;
      l.tr.style.background = COUL[v.niveau] || ''; l.tr.title = LIB[v.niveau] + ' — ' + v.raisons.join(' | ');
      if (v.niveau === 'ok' && l.statut === 'A confirmer') volOK += l.volume;
    });
    const aConf = lignes.filter((l) => l.statut === 'A confirmer');
    const lig = []; lig.push('Contrôle du ' + new Date().toLocaleString('fr-FR') + ' — ' + lignes.length + ' ligne(s) lues, ' + aConf.length + ' « A confirmer », ' + aVerifier.length + ' détail(s) ouvert(s)');
    ['erreur', 'examiner', 'ok'].forEach((n) => {
      lignes.filter((l) => ev.verdicts[l.id].niveau === n && l.statut === 'A confirmer').forEach((l) => lig.push(LIB[n] + ' | ' + l.id + ' | ' + l.refVendeur + ' | ' + l.refAcheteur + ' | ' + fmt(l.volume) + ' kg | ' + ev.verdicts[l.id].raisons.join(' ; ')));
    });
    lignes.filter((l) => l.statut !== 'A confirmer' && ['erreur', 'examiner'].indexOf(ev.verdicts[l.id].niveau) >= 0).forEach((l) => lig.push('(déjà ' + l.statut + ') ' + LIB[ev.verdicts[l.id].niveau] + ' | ' + l.id + ' | ' + l.refVendeur + ' | ' + ev.verdicts[l.id].raisons.join(' ; ')));
    dernierRapport = lig.join('\n');
    dernierControle = { lignes, ev, parConn };
    const carte = (l, n) => '<div style="border-left:4px solid ' + ({ ok: '#2E7D46', examiner: '#B8720A', erreur: '#B3261E' }[n]) + ';background:' + COUL[n] + ';margin:3px 0;padding:4px 6px"><b>' + esc(l.refVendeur) + '</b> · ' + esc(l.refAcheteur) + ' · ' + fmt(l.volume) + ' kg · n° ' + l.id + (l.statut !== 'A confirmer' ? ' <i>(' + esc(l.statut) + ')</i>' : '') + '<br><span style="color:#444">' + esc(ev.verdicts[l.id].raisons.join(' ; ')) + '</span>' + (ev.verdicts[l.id].ok ? '<details><summary style="cursor:pointer;color:#2E7D46">✔ ' + ev.verdicts[l.id].ok.length + ' point(s) conforme(s)</summary><div style="color:#2E5E3E">' + ev.verdicts[l.id].ok.map((x) => '✔ ' + esc(x)).join('<br>') + '</div></details>' : '') + '</div>';
    const bloc = (n) => lignes.filter((l) => ev.verdicts[l.id].niveau === n && (l.statut === 'A confirmer' || n === 'erreur' || n === 'examiner')).map((l) => carte(l, n)).join('');
    const okLignes = lignes.filter((l) => ev.verdicts[l.id].niveau === 'ok' && l.statut === 'A confirmer');
    dire('<div style="font-weight:bold;margin-bottom:4px">'
      + '<span style="color:#2E7D46">✅ ' + cpt.ok + ' à valider</span> · <span style="color:#B8720A">⚠ ' + cpt.examiner + ' à examiner</span> · <span style="color:#B3261E">❌ ' + cpt.erreur + ' erreur(s)</span></div>'
      + '<div style="color:#5B6B68;margin-bottom:6px">Lignes « A confirmer » à valider : ' + fmt(volOK) + ' kg, prime attendue ≈ ' + usd(volOK).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' USD (' + PRIME_USD_TONNE + ' USD/tonne = ' + PRIME_FCFA_KG + ' F/kg). Chaque détail a été ouvert et comparé au guide de déclaration et à ORIGEN.' + (pannes ? ' <b style="color:#b3261e">' + pannes + ' détail(s) non lu(s).</b>' : '') + '</div>'
      + bloc('erreur') + bloc('examiner')
      + (okLignes.length ? '<details open style="margin-top:4px"><summary style="cursor:pointer;color:#2E7D46">✅ ' + okLignes.length + ' ligne(s) conformes à valider</summary>' + okLignes.map((l) => carte(l, 'ok')).join('') + '</details>' : '')
      + '<div style="margin-top:6px;color:#777;font-size:11px">' + cpt.clos + ' ligne(s) annulée(s)/rejetée(s)/retirée(s), ' + cpt.hors + ' hors contrôle (ventes de lots aux clients, remboursements). Les lignes sont colorées dans le tableau ; survole une ligne pour voir la raison. Le robot ne confirme et ne rejette rien : c’est toi qui valides.</div>');
  }


  // ---------- RAPPORT D'ANOMALIES (CSV ouvrable dans Excel), rubrique par rubrique du guide ----------
  function rubrique(t) {
    const x = String(t);
    if (/^Date de responsabilité|^Activité/.test(x)) return 'Détails de la transaction';
    if (/vendeur/i.test(x) && !/acheteur/i.test(x)) return 'Vendeur';
    if (/acheteur|ECORIGINE/i.test(x)) return 'Acheteur';
    if (/^Type de transport|GSCN|^Connaissement \(C\)|^Date d’envoi/.test(x)) return 'Transport';
    if (/^Volume commercé|^Volume :|^Écart de|Doublon|^Dans ORIGEN/.test(x)) return 'Produit — volume (ticket de pesée)';
    if (/^Produit|^Variété|^Ligne produit|^Niveau de traçabilité/.test(x)) return 'Produit';
    if (/^Prime|^Total ID|^Empreinte/.test(x)) return 'Empreinte (prime)';
    if (/pièce|Ticket de pesée/i.test(x)) return 'Pièces jointes';
    if (/Connaissement inconnu|refoulé|Type de cacao|Coopérative :/.test(x)) return 'Contrôle ORIGEN';
    return 'Autre';
  }
  function rapportAnomalies() {
    if (!dernierControle) { dire('<b style="color:#b3261e">Lance d’abord « Contrôler les lignes affichées ».</b>'); return; }
    const { lignes, ev, parConn } = dernierControle;
    const q = (x) => '"' + String(x == null ? '' : x).replace(/"/g, '""') + '"';
    const rows = [['N° transaction', 'Connaissement', 'Coopérative (RACP)', 'Statut RACP', 'Volume RACP (kg)', 'Poids net payé ORIGEN (kg)', 'Poids ticket ORIGEN (kg)', 'Niveau', 'Rubrique du guide', 'Anomalie', 'Que faire']];
    const faire = { erreur: 'Ne pas valider : la coopérative doit corriger sa déclaration (ou ORIGEN si ORIGEN ≠ ticket)', examiner: 'À examiner avant de valider' };
    let n = 0;
    lignes.forEach((l) => {
      const v = ev.verdicts[l.id]; if (['erreur', 'examiner'].indexOf(v.niveau) < 0) return;
      const o = parConn[l.refVendeur] || {};
      (v.raisons || []).forEach((t) => { n++; rows.push([l.id, l.refVendeur, l.refAcheteur, l.statut, l.volume, o.net == null ? '' : o.net, o.ticket_net == null ? '' : o.ticket_net, v.niveau === 'erreur' ? 'ERREUR' : 'À EXAMINER', rubrique(t), t, faire[v.niveau]]); });
    });
    if (!n) { dire('<b style="color:#2E7D46">Aucune anomalie à rapporter</b> sur les lignes contrôlées.'); return; }
    const csv = '\ufeff' + rows.map((r) => r.map(q).join(';')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'Anomalies_declarations_RACP_' + new Date().toISOString().slice(0, 10) + '.csv'; document.body.appendChild(a); a.click(); a.remove();
    panneau().querySelector('#or-res').insertAdjacentHTML('afterbegin', '<div style="color:#B8720A;font-weight:bold">Rapport téléchargé : ' + n + ' anomalie(s) sur ' + lignes.filter((l) => ['erreur', 'examiner'].indexOf(ev.verdicts[l.id].niveau) >= 0).length + ' transaction(s).</div>');
  }

  async function chercherManquants() {
    const lignes = lireLignes(); dire('Recherche des camions RA d’ORIGEN absents des lignes affichées…');
    try {
      const r = await appeler('ra_camions', { depuis: '2026-09-01' });
      const m = manquants(lignes, r.camions).sort((a, b) => String(a.date).localeCompare(String(b.date)));
      dernierRapport = 'Camions RA d’ORIGEN absents des lignes affichées (' + m.length + ')\n' + m.map((c) => c.connaissement + ' | ' + c.coop + ' | ' + c.date + ' | ' + fmt(c.net) + ' kg').join('\n');
      dire('<div style="font-weight:bold">' + m.length + ' camion(s) RA d’ORIGEN sans vente « A confirmer / Confirmé » dans les ' + lignes.length + ' lignes affichées</div><div style="color:#B8720A;margin:4px 0">Compare avec TOUTES les lignes (statut « Tous », 100 par page) avant de conclure : un camion déjà confirmé sur une autre page apparaît ici à tort.</div>'
        + m.map((c) => '<div style="padding:2px 6px;border-bottom:1px solid #eee">' + esc(c.connaissement) + ' · ' + esc(c.coop) + ' · ' + esc(c.date) + ' · ' + fmt(c.net) + ' kg' + (c.declaration_ra_le ? ' · <i>déclaré ' + esc(c.declaration_ra_le) + ' (ORIGEN)</i>' : '') + '</div>').join(''));
    } catch (e) { dire('<b style="color:#b3261e">' + esc(e.message) + '</b>'); }
  }

  // le panneau s'affiche dès que la liste des transactions est présente (la page est reconstruite par OutSystems)
  let vu = false;
  setInterval(() => { try { if (tableau() && !document.getElementById('origen-racp')) { panneau(); vu = true; } else if (!tableau() && vu) { const p = document.getElementById('origen-racp'); if (p) p.remove(); vu = false; } } catch (e) { /* ignoré */ } }, 1500);
})();
