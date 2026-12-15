// ==UserScript==
// @name         Robot SAIGIC — validation des pesées (ORIGEN)
// @namespace    https://nabiouague-cpu.github.io/eco-traca/
// @version      0.4.2
// @description  Isaiah : prépare seul la page (Produit CACAO, Status A Valider, 100 lignes, Rechercher), lit la liste « Validation des pesées par exportateur » du SAIGIC, l'envoie à ORIGEN, et n'approuve / ne conteste QUE les pesées que Nabi a cochées dans ORIGEN (Déclaration › Pesées SAIGIC). Essai à blanc par défaut.
// @author       ECORIGINE — ORIGEN
// @match        https://www.conseilcafecacao.ci:8088/Pesee/ValidationExportateur*
// @updateURL    https://nabiouague-cpu.github.io/eco-traca/automate/origen-saigic-validation.user.js
// @downloadURL  https://nabiouague-cpu.github.io/eco-traca/automate/origen-saigic-validation.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @connect      sfjvtwzrnzjvyhfqxswm.supabase.co
// @run-at       document-idle
// ==/UserScript==

// Règles de sécurité (voir le document projet « handoff-origen-saigic-validation-pesees ») :
//  - le robot ne saisit ni ne stocke jamais de mot de passe : Nabi est déjà connecté au SAIGIC dans son Chrome ;
//  - il n'agit que sur les pesées demandées dans ORIGEN, l'une après l'autre (arrêt à la première qui échoue), et seulement si la pesée n'a toujours aucun statut et si son poids est celui que Nabi a vu ;
//  - en essai à blanc (par défaut) il ouvre la fenêtre Approuver / Contester, la relève, puis la ferme SANS rien confirmer ;
//  - en mode réel il refuse dès qu'un élément de la fenêtre est ambigu, et vérifie sur la liste relue que le statut a bien changé.
(function () {
  'use strict';
  const VERSION = '0.4.2';
  const API = 'https://sfjvtwzrnzjvyhfqxswm.supabase.co/functions/v1/saigic-validation';
  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const dodo = (ms) => new Promise((r) => setTimeout(r, ms));
  // Après « Valider », le SAIGIC affiche une fenêtre du navigateur « Validation pesées effectuée avec succès ! » (alert) qui BLOQUE la page tant que personne ne clique OK.
  // Pendant qu'Isaiah agit (agit = true), on lit le message et on laisse passer sans blocage ; le reste du temps (Nabi à la main) la fenêtre s'affiche comme d'habitude.
  let agit = false; const alertes = [];
  let confirmOrig = null;
  try {
    const aO = W.alert.bind(W); confirmOrig = W.confirm.bind(W);
    W.alert = function (m) { if (agit) { alertes.push(String(m)); return undefined; } return aO(m); };
    W.confirm = function (m) { if (agit) { alertes.push('[confirmation] ' + m); return /valid|pes[eé]e|confirm/i.test(String(m)); } return confirmOrig(m); };
  } catch (e) { /* ignoré */ }
  const nb = (v) => { const x = parseFloat(String(v == null ? '' : v).replace(/[\s ]/g, '').replace(',', '.')); return isNaN(x) ? 0 : x; };
  const txt = (e) => String((e && (e.innerText || e.textContent)) || '').replace(/\s+/g, ' ').trim();
  const visible = (e) => !!(e && (e.offsetWidth || e.offsetHeight || e.getClientRects().length)) && getComputedStyle(e).visibility !== 'hidden';
  const essaiActif = () => GM_getValue('essai', 'oui') !== 'non';
  let occupe = false, listeUrl = '', dernierStatuts = {}, ajaxN = 0;

  function appeler(action, data) {
    return new Promise((resolve, reject) => {
      const token = GM_getValue('token', '');
      if (!token) { reject(new Error('Colle d’abord le code de liaison (ORIGEN › Déclaration › Saisie OBC › 🔑).')); return; }
      GM_xmlhttpRequest({
        method: 'POST', url: API, headers: { 'Content-Type': 'application/json' }, data: JSON.stringify(Object.assign({ token, action, version: VERSION, essai: essaiActif() }, data || {})),
        onload: (r) => { try { const j = JSON.parse(r.responseText); if (r.status >= 400 || j.erreur) reject(new Error(j.erreur || ('Erreur ' + r.status))); else resolve(j); } catch (e) { reject(new Error('Réponse illisible d’ORIGEN')); } },
        onerror: () => reject(new Error('ORIGEN injoignable (réseau)')), ontimeout: () => reject(new Error('ORIGEN ne répond pas')), timeout: 45000,
      });
    });
  }

  // ---------- Lecture de la liste : on rejoue la requête que la page vient de faire (mêmes filtres que Nabi) ----------
  function accrocher() {
    const $ = W.jQuery || W.$; if (!$ || !$(document).ajaxComplete) return false;
    $(document).ajaxComplete((e, xhr, s) => { try { if (/AjaxHandlerIndex/i.test(s && s.url || '') && (s.type || 'GET').toUpperCase() === 'GET') { ajaxN++; listeUrl = s.url; GM_setValue('listeUrl', s.url); } } catch (x) { /* ignoré */ } });
    return true;
  }
  function produitCacao() {
    return [...document.querySelectorAll('select')].some((s) => /^CACAO/i.test(txt(s.options[s.selectedIndex] || {})));
  }
  const statutDe = (v) => (v === 'Oui' || v === true ? 'Approuvé' : v === 'Non' ? 'Contesté' : '');
  async function lireListe() {
    const url = listeUrl || GM_getValue('listeUrl', '');
    if (!url) throw new Error('Aucune recherche faite : choisis Produit = CACAO, Période depuis le 01/09/2026, puis clique « Rechercher ».');
    if (!produitCacao()) throw new Error('Le filtre Produit n’est pas CACAO : choisis CACAO puis « Rechercher ».');
    const lignes = []; let start = 0, total = 0;
    for (let i = 0; i < 40; i++) {
      const u = new URL(url, location.origin); u.searchParams.set('Approuve', 'Toutes'); u.searchParams.set('iDisplayStart', String(start)); u.searchParams.set('iDisplayLength', '100'); u.searchParams.set('sEcho', String(900 + i));
      const r = await fetch(u.toString(), { credentials: 'same-origin', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
      if (!r.ok) throw new Error('Liste du SAIGIC : HTTP ' + r.status);
      let js; try { js = await r.json(); } catch (e) { throw new Error('Liste du SAIGIC illisible (session expirée ? reconnecte-toi).'); }
      const rows = js.aaData || js.data || []; lignes.push(...rows);
      total = parseInt(js.iTotalDisplayRecords || js.recordsFiltered || lignes.length, 10) || lignes.length;
      start += 100; if (!rows.length || start >= total) break;
    }
    return lignes.filter((x) => x && x.CodePesee).map((x) => ({ code: String(x.CodePesee).trim(), fournisseur: x.NomFournisseur || '', date: x.DatePesee || '', sacs: nb(x.NbSacsAcceptes), poids: nb(x.PoidsNetAccepte), statut: statutDe(x.ValidationExp), declare: x.Declaration_Id ? 'oui' : '' }));
  }

  // ---------- Fenêtre Approuver / Contester ----------
  const commandes = () => [...document.querySelectorAll('button, input[type=button], input[type=submit], a.btn, label')].filter(visible);
  function boutonValider() {
    return [...document.querySelectorAll('button, input[type=button], input[type=submit], a.btn')].filter((b) => visible(b) && /^valider$/i.test(txt(b) || b.value || '') && !b.closest('.modal, [role=dialog], .ui-dialog'))[0] || null;
  }
  // Fenêtre « Validation des pesées » (vue sur capture de Nabi) : Pesées (code), Commentaire, Action (liste Approuver / Contester), boutons Valider / Annuler, croix
  function fenetre() {
    const c = [...document.querySelectorAll('.modal, [role=dialog], .ui-dialog, .bootbox, .swal2-popup, #dialogTarget, div')].filter(visible)
      .filter((d) => /Validation des pes/i.test(txt(d)) && /Merci de confirmer/i.test(txt(d)) && d.querySelector('select') && d.querySelector('textarea') && [...d.querySelectorAll('button, input[type=button], input[type=submit]')].some((b) => visible(b) && /^valider$/i.test((txt(b) || b.value || '').trim())));
    return c.length ? c[c.length - 1] : null;   // le plus imbriqué
  }
  function releve(d) {
    const el = (x) => ({ t: x.tagName.toLowerCase(), type: x.type || '', id: x.id || '', name: x.name || '', v: String(x.value || '').slice(0, 30), txt: txt(x).slice(0, 40), dis: !!x.disabled });
    return 'TEXTE: ' + txt(d).slice(0, 700) + ' | CONTROLES: ' + JSON.stringify([...d.querySelectorAll('input,select,textarea,button,a.btn,label')].filter(visible).slice(0, 25).map(el));
  }
  async function attendre(f, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const r = f(); if (r) return r; await dodo(250); } return null; }
  function fermer(d) {
    const b = [...d.querySelectorAll('button, a, input[type=button]')].filter(visible).find((x) => /^(annuler|fermer|close|x|×)$/i.test((txt(x) || x.value || x.getAttribute('aria-label') || '').trim()));
    if (b) b.click(); else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
  }
  function ligneDe(code) {
    return [...document.querySelectorAll('table tbody tr')].filter(visible).find((tr) => new RegExp('(^|\\s)' + code.replace(/[-]/g, '\\-') + '(\\s|$)').test(txt(tr))) || null;
  }

  // Exécute UN ordre : { code_pesee, ordre_choix, ordre_commentaire, ordre_poids_kg }
  async function executer(o, courant) {
    const essai = essaiActif(), code = o.code_pesee;
    if (courant.statut) return { etat: courant.statut === (o.ordre_choix === 'contester' ? 'Contesté' : 'Approuvé') ? 'fait' : 'echec', message: courant.statut === (o.ordre_choix === 'contester' ? 'Contesté' : 'Approuvé') ? 'Déjà « ' + courant.statut + ' » sur le SAIGIC : rien à refaire.' : 'La pesée a déjà un statut (« ' + courant.statut + ' ») : rien fait.' };
    if (Math.abs(courant.poids - nb(o.ordre_poids_kg)) > 0.5) return { etat: 'echec', message: 'Le poids a changé (ORIGEN ' + o.ordre_poids_kg + ' kg, SAIGIC ' + courant.poids + ' kg) : rien fait.' };
    if (o.ordre_choix === 'contester' && !String(o.ordre_commentaire || '').trim()) return { etat: 'echec', message: 'Contestation sans commentaire : rien fait.' };
    const tr = ligneDe(code);
    if (!tr) return { etat: 'echec', message: 'La pesée ' + code + ' n’est pas affichée dans le tableau (affiche 100 lignes, trie par Status, relance « Rechercher »).' };
    const cb = tr.querySelector('input[type=checkbox]'); if (!cb) return { etat: 'echec', message: 'Case à cocher introuvable sur la ligne.' };
    // une seule ligne cochée
    document.querySelectorAll('table tbody input[type=checkbox]:checked').forEach((x) => { if (x !== cb) x.click(); });
    if (!cb.checked) cb.click();
    await dodo(500);
    const bv = boutonValider();
    if (!bv || bv.disabled || bv.classList.contains('disabled')) { if (cb.checked) cb.click(); return { etat: 'echec', message: 'Le bouton « Valider » est inactif : sur le SAIGIC, mets le filtre Status sur « A Valider » puis « Rechercher ». Rien fait.' }; }
    bv.click();
    const d = await attendre(fenetre, 8000);
    if (!d) { if (cb.checked) cb.click(); return { etat: 'echec', message: 'La fenêtre « Validation des pesées » ne s’est pas ouverte : rien fait.' }; }
    const rel = releve(d);
    try { await appeler('releve', { texte: code + ' · ' + rel }); } catch (e) { /* ignoré */ }
    if (essai) {
      const cc = [...d.querySelectorAll('input[type=text], input:not([type])')].filter(visible)[0], se = d.querySelector('select'), te = d.querySelector('textarea');
      const opts = se ? [...se.options].map((x) => txt(x)).join('/') : '';
      const bilan = 'code affiché « ' + (cc ? cc.value : '?') + ' »' + (cc && String(cc.value).trim().toUpperCase() === code.toUpperCase() ? ' = pesée demandée' : ' ≠ pesée demandée') + ' · liste Action : ' + opts + ' · commentaire : ' + (te ? 'oui' : 'NON');
      const bon = cc && String(cc.value).trim().toUpperCase() === code.toUpperCase() && /approuver/i.test(opts) && /contester/i.test(opts) && te;
      fermer(d); await dodo(500); if (cb.checked) cb.click();
      if (!bon) return { etat: 'echec', message: 'Essai à blanc : fenêtre ouverte mais inattendue (' + bilan + '). Rien confirmé.' };
      GM_setValue('releve_ok', 'oui');
      return { etat: 'essai', message: 'Essai à blanc réussi : ' + bilan + '. Rien confirmé. ' + (o.ordre_choix === 'contester' ? 'Contestation' : 'Approbation') + ' prête.' };
    }
    if (GM_getValue('releve_ok', 'non') !== 'oui') { fermer(d); if (cb.checked) cb.click(); return { etat: 'echec', message: 'Mode réel refusé : fais d’abord un essai à blanc réussi (relevé de la fenêtre).' }; }
    // Contrôles de la fenêtre : le code affiché doit être celui de la pesée ; l'Action est une liste (Approuver / Contester) ; le commentaire est une zone de texte
    const champCode = [...d.querySelectorAll('input[type=text], input:not([type])')].filter(visible)[0];
    if (!champCode || String(champCode.value || '').trim().toUpperCase() !== code.toUpperCase()) { fermer(d); if (cb.checked) cb.click(); return { etat: 'echec', message: 'La fenêtre affiche « ' + (champCode ? champCode.value : '?') + ' » au lieu de ' + code + ' : rien fait.' }; }
    const sel = d.querySelector('select'), ta = d.querySelector('textarea');
    const opt = [...sel.options].filter((x) => (o.ordre_choix === 'contester' ? /^contester/i : /^approuver/i).test(txt(x)));
    if (opt.length !== 1) { fermer(d); if (cb.checked) cb.click(); return { etat: 'echec', message: 'Liste Action inattendue (' + opt.length + ' option « ' + o.ordre_choix + ' ») : rien fait.' }; }
    sel.value = opt[0].value; sel.dispatchEvent(new Event('change', { bubbles: true }));
    if (txt(sel.options[sel.selectedIndex]).toLowerCase().indexOf(o.ordre_choix === 'contester' ? 'contest' : 'approuv') !== 0) { fermer(d); if (cb.checked) cb.click(); return { etat: 'echec', message: 'Le choix Action n\u2019a pas pris : rien fait.' }; }
    if (o.ordre_choix === 'contester') { ta.value = String(o.ordre_commentaire); ta.dispatchEvent(new Event('input', { bubbles: true })); ta.dispatchEvent(new Event('change', { bubbles: true })); } else if (String(o.ordre_commentaire || '').trim()) { ta.value = String(o.ordre_commentaire); ta.dispatchEvent(new Event('input', { bubbles: true })); }
    const conf = [...d.querySelectorAll('button, input[type=button], input[type=submit], a.btn')].filter((x) => visible(x) && /^valider$/i.test((txt(x) || x.value || '').trim()));
    if (conf.length !== 1) { fermer(d); if (cb.checked) cb.click(); return { etat: 'echec', message: 'Bouton de confirmation ambigu (' + conf.length + ') : rien envoyé.' }; }
    alertes.length = 0; agit = true;
    conf[0].click();
    return { etat: 'envoye', message: 'Confirmation cliquée : vérification sur la liste relue…' };
  }

  // ---------- Préparation de la page par Isaiah : Produit CACAO, Status « A Valider », Afficher 100, Rechercher (comme le ferait Nabi) ----------
  // Jamais de clic sur « Valider » ici : on ne fait que régler les filtres et lancer la recherche.
  const sans = (x) => String(x || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  function controleDe(libelle) {
    const re = new RegExp('^' + libelle, 'i');
    const labs = [...document.querySelectorAll('label, th, td, span, div, strong, b, p')].filter((l) => visible(l) && txt(l).length < 30 && re.test(sans(txt(l))) && !l.querySelector('select, input, textarea, button'));
    for (const l of labs) {
      if (l.htmlFor) { const c = document.getElementById(l.htmlFor); if (c) return c; }
      const n = l.nextElementSibling;
      if (n) { const c = n.matches('select,input,textarea') ? n : n.querySelector('select,input:not([type=checkbox]),textarea'); if (c) return c; }
      const bloc = l.closest('.form-group, .row, tr, div');
      if (bloc) { const c = bloc.querySelector('select,input:not([type=checkbox]),textarea'); if (c) return c; }
    }
    return null;
  }
  function choisirOption(sel, re) {
    const o = [...sel.options].filter((x) => re.test(sans(txt(x))));
    if (o.length !== 1) return false;
    sel.value = o[0].value;
    try { const $ = W.jQuery || W.$; if ($) $(sel).val(o[0].value).trigger('change'); } catch (e) { /* ignoré */ }
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return sel.options[sel.selectedIndex] === o[0];
  }
  const selects = () => [...document.querySelectorAll('select')].filter(visible);
  const optionChoisie = (sel) => sans(txt(sel && sel.options[sel.selectedIndex] || {}));
  async function diagnostic(pourquoi) {
    const f = selects().slice(0, 14).map((s) => ({ id: s.id || '', name: s.name || '', choisi: optionChoisie(s), options: [...s.options].slice(0, 8).map((x) => txt(x)) }));
    const b = [...document.querySelectorAll('button, input[type=button], input[type=submit], a.btn')].filter(visible).slice(0, 14).map((x) => (txt(x) || x.value || '').slice(0, 25));
    try { await appeler('releve', { texte: 'PRÉPARATION ÉCHOUÉE · ' + pourquoi + ' · SELECTS: ' + JSON.stringify(f) + ' · BOUTONS: ' + JSON.stringify(b) }); } catch (e) { /* ignoré */ }
  }
  // Sur le vrai SAIGIC (vérifié le 15/12) : Produit = liste CAFE/CACAO (Prdt_Id), Status = liste contenant « A Valider » (le libellé « Status » est collé à la liste Acceptation : on ne s'y fie pas),
  // Période = case + deux dates jj/mm/aaaa, Afficher = liste « tblPesees_length » (10, 20, 50, 100).
  async function preparerPage(dit) {
    dit('Isaiah règle les filtres…');
    const aOpt = (s, re) => [...s.options].some((x) => re.test(sans(txt(x))));
    const prod = selects().find((s) => aOpt(s, /^cacao$/) && aOpt(s, /^cafe$/));
    if (!prod) { await diagnostic('liste Produit (CAFE/CACAO) introuvable'); throw new Error('Isaiah ne trouve pas le filtre Produit : diagnostic envoyé à ORIGEN.'); }
    if (!/^cacao/.test(optionChoisie(prod))) { if (!choisirOption(prod, /^cacao$/)) { await diagnostic('option CACAO refusée'); throw new Error('Isaiah n’a pas pu choisir Produit = CACAO : diagnostic envoyé à ORIGEN.'); } await dodo(1200); }
    const stt = selects().find((s) => aOpt(s, /^a\s*valider/));
    if (!stt) { await diagnostic('liste Status (A Valider) introuvable'); throw new Error('Isaiah ne trouve pas le filtre Status : diagnostic envoyé à ORIGEN.'); }
    if (!/^a\s*valider/.test(optionChoisie(stt))) { if (!choisirOption(stt, /^a\s*valider/)) { await diagnostic('option « A Valider » refusée'); throw new Error('Isaiah n’a pas pu choisir Status = « A Valider » : diagnostic envoyé à ORIGEN.'); } await dodo(500); }
    const lon = selects().find((s) => /length/i.test(s.name || '') && [...s.options].some((x) => txt(x) === '100'));
    if (lon && txt(lon.options[lon.selectedIndex] || {}) !== '100') { choisirOption(lon, /^100$/); await dodo(500); }
    // Période : case cochée et début au plus tard le 01/09/2026
    const caseP = document.getElementById('optPeriode'); if (caseP && !caseP.checked) caseP.click();
    const dates = [...document.querySelectorAll('input[type=text], input:not([type])')].filter((x) => visible(x) && /^\d{2}\/\d{2}\/\d{4}$/.test(String(x.value || '').trim()));
    if (dates.length) { const [j, m, a] = dates[0].value.trim().split('/').map(Number); if (new Date(a, m - 1, j) > new Date(2026, 8, 1)) { dates[0].value = '01/09/2026'; try { const $ = W.jQuery || W.$; if ($) $(dates[0]).trigger('change'); } catch (e) { /* ignoré */ } dates[0].dispatchEvent(new Event('change', { bubbles: true })); } }
    const br = [...document.querySelectorAll('button, input[type=button], input[type=submit], a.btn')].filter((b) => visible(b) && /^rechercher$/i.test((txt(b) || b.value || '').trim()) && !b.closest('.modal, [role=dialog], .ui-dialog'))[0];
    if (!br) { await diagnostic('bouton Rechercher introuvable'); throw new Error('Isaiah ne trouve pas le bouton « Rechercher » : diagnostic envoyé à ORIGEN.'); }
    const n0 = ajaxN; dit('Isaiah clique « Rechercher »…'); br.click();
    const ok = await attendre(() => ajaxN > n0, 25000);
    if (!ok) throw new Error('La recherche du SAIGIC n’a pas répondu en 25 s : rien fait.');
    await dodo(1500);
    if (!produitCacao() || !/^a\s*valider/.test(optionChoisie(stt))) { await diagnostic('filtres non pris après Rechercher'); throw new Error('Les filtres (CACAO, A Valider) ne sont pas restés après « Rechercher » : rien fait.'); }
  }

  // ---------- Un tour ----------
  async function tour(manuel) {
    if (occupe) return; occupe = true; const etat = document.getElementById('sg-etat');
    const dit = (m) => { if (etat) etat.textContent = m; };
    try {
      await preparerPage(dit);
      dit('Lecture de la liste…');
      let liste = await lireListe();
      const stat = {}; liste.forEach((l) => { stat[l.code] = l; });
      await appeler('scan', { lignes: liste, message: liste.filter((l) => !l.statut).length + ' pesée(s) sans statut sur ' + liste.length + ' lues' });
      const { ordres } = await appeler('ordres');
      let note = '', faits = 0;
      // Tous les ordres demandés par Nabi, l'un après l'autre ; arrêt à la première pesée qui échoue (les suivantes restent en attente)
      for (const o of (ordres || [])) {
        const cur = stat[o.code_pesee];
        if (!cur) { note += ' · ' + o.code_pesee + ' : absente de la liste lue'; continue; }
        await appeler('resultat', { id: o.code_pesee, etat: 'en_cours', message: 'Le robot traite cette pesée…' });
        dit('Traitement de ' + o.code_pesee + ' (' + (faits + 1) + '/' + ordres.length + ')…');
        let r; try { r = await executer(o, cur); } catch (e) { r = { etat: 'echec', message: 'Erreur : ' + (e && e.message || e) }; }
        if (r.etat === 'envoye') {
          await attendre(() => alertes.length > 0, 15000); await dodo(2000);
          const msgSaigic = alertes.join(' | ');
          const apres = await lireListe(); const n = apres.find((l) => l.code === o.code_pesee);
          const attendu = o.ordre_choix === 'contester' ? 'Contesté' : 'Approuvé';
          r = n && n.statut === attendu ? { etat: 'fait', message: attendu + ' sur le SAIGIC (vérifié sur la liste relue)' + (msgSaigic ? ' · message du SAIGIC : « ' + msgSaigic + ' »' : '') + '.' } : { etat: 'echec', message: 'Confirmation cliquée mais le statut lu est « ' + (n ? n.statut || 'vide' : 'absent') + ' »' + (msgSaigic ? ' · message du SAIGIC : « ' + msgSaigic + ' »' : '') + ' : à vérifier sur le SAIGIC.' };
          apres.forEach((l) => { stat[l.code] = l; liste = apres; });
          await appeler('scan', { lignes: apres, message: 'Relecture après ' + o.code_pesee });
        }
        await appeler('resultat', { id: o.code_pesee, etat: r.etat, message: r.message });
        note += ' · ' + o.code_pesee + ' : ' + r.message; faits++;
        if (r.etat === 'echec') { note += ' · arrêt : les pesées suivantes restent en attente'; break; }
        await dodo(1500);
      }
      dit('Dernier tour : ' + new Date().toLocaleTimeString('fr-FR') + ' · ' + liste.filter((l) => !l.statut).length + ' sans statut' + note);
    } catch (e) {
      dit('⚠ ' + (e && e.message || e));
      try { await appeler('signe', { message: '⚠ ' + String(e && e.message || e).slice(0, 200) }); } catch (x) { /* ignoré */ }
    } finally { agit = false; occupe = false; }
  }

  // ---------- Panneau ----------
  // Panneau déplaçable : on le glisse par sa barre verte (en haut, en bas, à gauche, à droite) ; sa place est retenue ; double-clic sur la barre = retour en bas à droite
  function placer(p, x, y) {
    const W = window.innerWidth || 1200, H = window.innerHeight || 800;
    x = Math.max(0, Math.min(x, W - 80)); y = Math.max(0, Math.min(y, H - 40));
    p.style.left = x + 'px'; p.style.top = y + 'px'; p.style.right = 'auto'; p.style.bottom = 'auto'; return { x, y };
  }
  function rendreDeplacable(p) {
    const tete = p.firstElementChild; tete.style.cursor = 'move'; tete.style.userSelect = 'none'; tete.title = 'Glisse pour déplacer · double-clic = remettre en bas à droite';
    try { const pos = JSON.parse(GM_getValue('pos', 'null')); if (pos && typeof pos.x === 'number') placer(p, pos.x, pos.y); } catch (e) { /* ignoré */ }
    tete.addEventListener('mousedown', (ev) => {
      const r = p.getBoundingClientRect(); const dx = ev.clientX - r.left, dy = ev.clientY - r.top; let pos = null;
      const bouge = (m) => { pos = placer(p, m.clientX - dx, m.clientY - dy); };
      const fin = () => { document.removeEventListener('mousemove', bouge); document.removeEventListener('mouseup', fin); if (pos) { try { GM_setValue('pos', JSON.stringify(pos)); } catch (e) { /* ignoré */ } } };
      document.addEventListener('mousemove', bouge); document.addEventListener('mouseup', fin); ev.preventDefault();
    });
    tete.addEventListener('dblclick', () => { p.style.left = ''; p.style.top = ''; p.style.right = '12px'; p.style.bottom = '12px'; try { GM_setValue('pos', 'null'); } catch (e) { /* ignoré */ } });
  }
  function panneau() {
    if (document.getElementById('origen-saigic')) return;
    const p = document.createElement('div'); p.id = 'origen-saigic';
    p.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:99999;width:460px;min-width:320px;max-width:95vw;max-height:90vh;overflow:auto;resize:both;background:#fff;border:2px solid #0E3B36;border-radius:10px;font:14px Arial;box-shadow:0 4px 18px rgba(0,0,0,.3)';
    p.innerHTML = '<div style="background:#0E3B36;color:#fff;padding:7px 10px;font-weight:bold">Isaiah · robot SAIGIC <small>v' + VERSION + '</small> <small style="font-weight:normal;opacity:.7">(glisse pour déplacer · coin bas-droit = agrandir)</small></div><div style="padding:12px">'
      + '<input id="sg-token" placeholder="Code de liaison (ORIGEN › Déclaration › Saisie OBC › 🔑)" style="display:none;width:100%;box-sizing:border-box;border:1px solid #bbb;border-radius:5px;padding:8px;font-size:13px;margin-bottom:8px">'
      + '<button id="sg-go" style="width:100%;background:#1F6E5C;color:#fff;border:0;border-radius:6px;padding:10px;font-size:14px;cursor:pointer;font-weight:bold;margin-bottom:8px">Lire et exécuter maintenant</button>'
      + '<label style="display:block;margin-bottom:3px"><input type="checkbox" id="sg-tours"> 🔄 Tours automatiques toutes les 5 min</label>'
      + '<label style="display:block;margin-bottom:5px"><input type="checkbox" id="sg-essai"> 🧪 Essai à blanc (ne confirme rien)</label>'
      + '<div style="font-size:12px;color:#5B6B68;margin-bottom:6px">Isaiah règle seul les filtres (Produit CACAO, Status « A Valider », 100 lignes) et clique « Rechercher » à chaque tour : il suffit de laisser cette page ouverte.</div><div id="sg-etat" style="color:#333;font-size:13px;line-height:1.4;max-height:40vh;overflow:auto;white-space:normal;word-break:break-word">En attente.</div></div>';
    document.body.appendChild(p); rendreDeplacable(p);
    const cT = p.querySelector('#sg-tours'), cE = p.querySelector('#sg-essai'), tok = p.querySelector('#sg-token');
    cT.checked = GM_getValue('tours', 'non') === 'oui'; cE.checked = essaiActif();
    cT.onchange = () => GM_setValue('tours', cT.checked ? 'oui' : 'non');
    cE.onchange = () => {
      if (!cE.checked && !(confirmOrig || confirm)('Passer en MODE RÉEL ?\n\nLe robot approuvera ou contestera vraiment, sur le SAIGIC, les pesées que tu coches dans ORIGEN.')) { cE.checked = true; return; }
      GM_setValue('essai', cE.checked ? 'oui' : 'non');
    };
    if (!GM_getValue('token', '')) tok.style.display = '';
    tok.onchange = () => { GM_setValue('token', tok.value.trim()); tok.style.display = 'none'; };
    p.querySelector('#sg-go').onclick = () => tour(true);
  }

  function demarrer() {
    panneau();
    let essais = 0; const t = setInterval(() => { if (accrocher() || ++essais > 40) clearInterval(t); }, 500);
    setInterval(() => { if (GM_getValue('tours', 'non') === 'oui' && GM_getValue('token', '') && !occupe && document.visibilityState === 'visible') tour(false); }, 5 * 60 * 1000);
    setInterval(() => { if (GM_getValue('token', '') && !occupe) appeler('signe', { message: 'Page ouverte' }).catch(() => {}); }, 60 * 1000);
  }
  if (typeof module !== 'undefined') module.exports = { nb, statutDe };
  else demarrer();
})();
