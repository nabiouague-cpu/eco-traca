// ==UserScript==
// @name         Robot SAIGIC — validation des pesées (ORIGEN)
// @namespace    https://nabiouague-cpu.github.io/eco-traca/
// @version      0.5.0
// @description  Isaiah : prépare seul la page (Produit CACAO, Status A Valider, 100 lignes, Rechercher), lit la liste « Validation des pesées par exportateur » du SAIGIC, l'envoie à ORIGEN, et n'approuve / ne conteste QUE les pesées que Nabi a cochées dans ORIGEN (Déclaration › Pesées SAIGIC). Essai à blanc par défaut.
// @author       ECORIGINE — ORIGEN
// @match        https://www.conseilcafecacao.ci:8088/Pesee/ValidationExportateur*
// @match        https://www.conseilcafecacao.ci:8088/Pesee/DeclarationExportateur*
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
  const VERSION = '0.5.0';
  const API = 'https://sfjvtwzrnzjvyhfqxswm.supabase.co/functions/v1/saigic-validation';
  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const dodo = (ms) => new Promise((r) => setTimeout(r, ms));
  // Après « Valider », le SAIGIC affiche une fenêtre du navigateur « Validation pesées effectuée avec succès ! » (alert) qui BLOQUE la page tant que personne ne clique OK.
  // Pendant qu'Isaiah agit (agit = true), on lit le message et on laisse passer sans blocage ; le reste du temps (Nabi à la main) la fenêtre s'affiche comme d'habitude.
  let agit = false; const alertes = [];
  let confirmOrig = null;
  try {
    const aO = W.alert.bind(W); confirmOrig = W.confirm.bind(W);
    W.alert = function (m) { if (agit) { alertes.push(String(m)); try { if (GM_getValue('decl_en_cours', '')) GM_setValue('decl_msg', String(m).slice(0, 300)); } catch (x) { /* ignoré */ } return undefined; } return aO(m); };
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
      let note = '', faits = 0, approuvees = 0;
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
        note += ' · ' + o.code_pesee + ' : ' + r.message; faits++; if (r.etat === 'fait' && o.ordre_choix === 'approuver') approuvees++;
        if (r.etat === 'echec') { note += ' · arrêt : les pesées suivantes restent en attente'; break; }
        await dodo(1500);
      }
      if (!essaiActif() && GM_getValue('declarer', 'oui') !== 'non' && approuvees > 0 && !note.includes('arrêt')) { GM_setValue('decl_auto', 'oui'); dit('Validation faite : j’ouvre l’écran de déclaration…'); await dodo(1500); location.href = PAGE_DECL; return; }
      dit('Dernier tour : ' + new Date().toLocaleTimeString('fr-FR') + ' · ' + liste.filter((l) => !l.statut).length + ' sans statut' + note);
    } catch (e) {
      dit('⚠ ' + (e && e.message || e));
      try { await appeler('signe', { message: '⚠ ' + String(e && e.message || e).slice(0, 200) }); } catch (x) { /* ignoré */ }
    } finally { agit = false; occupe = false; }
  }


  // ---------- Déclaration des achats brousse (écran « Déclaration des pesées Exportateur ») ----------
  // Déroulé réel du SAIGIC : Produit CACAO › Rechercher (la fiche apparaît : n° de ticket + pesées APPROUVÉES non déclarées, par semaine) › Imprimer (active Enregistrer) › Enregistrer.
  // Le SAIGIC déclare d'un coup TOUTES les pesées approuvées en attente (on ne peut pas en choisir) ; seules les pesées approuvées et non refoulées y figurent.
  const PAGE_VALID = '/Pesee/ValidationExportateur', PAGE_DECL = '/Pesee/DeclarationExportateur';
  const surDecl = () => /\/Pesee\/DeclarationExportateur/i.test(location.pathname);
  const lignesDe = (id) => [...document.querySelectorAll('#' + id + ' tbody tr, #' + id + ' tr')].filter((tr) => tr.querySelector('td') && !tr.querySelector('th')).map((tr) => [...tr.children].map((c) => txt(c)));
  function ficheLue() {
    const kv = {}; lignesDe('peeps').forEach((c) => { if (c.length > 1) kv[c[0].toLowerCase()] = c[1].replace(/^[:\s]+/, ''); });
    const ticket = Object.keys(kv).filter((k) => /ticket/.test(k)).map((k) => kv[k])[0] || '';
    const produit = Object.keys(kv).filter((k) => /produit/.test(k)).map((k) => kv[k])[0] || '';
    const semaines = lignesDe('tblPesee').filter((c) => c.length >= 6 && /^\d+$/.test(c[3]) && nb(c[5]) > 0).map((c) => ({ recolte: c[0], semaine: c[3], parite: c[4], kg: nb(c[5]) }));
    return { ticket, produit, semaines, total: semaines.reduce((a, x) => a + x.kg, 0) };
  }
  function detailLu() { return lignesDe('tblpeseeDetail').filter((c) => c.length >= 4 && /\w-\d/.test(c[0])).map((c) => ({ code: c[0], date: c[1], sacs: nb(c[2]), kg: nb(c[3]) })); }
  async function preparerDeclaration(dit) {
    dit('Déclaration : choix du produit CACAO…');
    const sel = document.getElementById('ProduitFamille'); if (!sel) throw new Error('Écran de déclaration introuvable (liste « Produit » absente) : rien fait.');
    const o = [...sel.options].find((x) => /^cacao/i.test(txt(x))); if (!o) throw new Error('Option CACAO absente de la liste Produit : rien fait.');
    sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); try { (W.jQuery || W.$)(sel).trigger('change'); } catch (e) { /* ignoré */ }
    await dodo(600);
    const rech = document.getElementById('btnRechercher'); if (!rech) throw new Error('Bouton « Rechercher » introuvable : rien fait.');
    rech.click();
    const ok = await attendre(() => { const f = ficheLue(); return f.ticket || /aucune\s+d[eé]claration/i.test(txt(document.body)); }, 25000);
    if (!ok) throw new Error('Le SAIGIC n’a pas répondu à « Rechercher » en 25 s : rien déclaré.');
    await dodo(1500);
  }
  // Retourne { etat: 'rien' | 'essai' | 'fait' | 'echec', message }
  async function declarer(dit) {
    const reel = !essaiActif();
    await preparerDeclaration(dit);
    const f = ficheLue();
    if (!f.semaines.length) return { etat: 'rien', message: 'Rien à déclarer : aucune pesée approuvée en attente sur l’écran de déclaration.' };
    if (!/cacao/i.test(f.produit)) return { etat: 'echec', message: 'La fiche n’est pas du produit CACAO (« ' + f.produit + ' ») : rien déclaré.' };
    if (!f.ticket) return { etat: 'echec', message: 'La fiche n’a pas de n° de ticket : rien déclaré.' };
    // Contrôle : pour chaque semaine, le détail des pesées doit totaliser exactement la quantité de la fiche
    const codes = []; let sacs = 0;
    const lignes = [...document.querySelectorAll('#tblPesee tbody tr')].filter((tr) => tr.querySelector('.detail'));
    if (lignes.length !== f.semaines.length) return { etat: 'echec', message: 'Boutons « Détails » (' + lignes.length + ') ≠ semaines de la fiche (' + f.semaines.length + ') : rien déclaré.' };
    for (let i = 0; i < f.semaines.length; i++) {
      dit('Déclaration : contrôle de la semaine ' + f.semaines[i].semaine + ' (' + (i + 1) + '/' + f.semaines.length + ')…');
      lignes[i].querySelector('.detail').click();
      const ok = await attendre(() => { const d = detailLu(); return d.length && Math.abs(d.reduce((a, x) => a + x.kg, 0) - f.semaines[i].kg) < 1; }, 20000);
      if (!ok) return { etat: 'echec', message: 'Semaine ' + f.semaines[i].semaine + ' : le détail des pesées ne totalise pas ' + f.semaines[i].kg + ' kg : rien déclaré.' };
      detailLu().forEach((x) => { codes.push(x.code); sacs += x.sacs; });
    }
    const resume = codes.length + ' pesée(s) · ' + sacs + ' sacs · ' + f.total + ' kg · ticket ' + f.ticket + ' · semaines ' + f.semaines.map((x) => x.semaine).join(', ');
    if (!reel) { GM_setValue('releve_decl_ok', 'oui'); return { etat: 'essai', message: 'ESSAI À BLANC : fiche lue et contrôlée (' + resume + '). Rien enregistré.' }; }
    if (GM_getValue('releve_decl_ok', 'non') !== 'oui') return { etat: 'echec', message: 'Mode réel refusé : fais d’abord un essai à blanc de la déclaration.' };
    // Réel : Imprimer (sans ouvrir de fenêtre) puis Enregistrer
    const imp = document.getElementById('btnImprimer'), enr = document.getElementById('btnEnregistrer');
    if (!imp || !enr) return { etat: 'echec', message: 'Boutons Imprimer / Enregistrer introuvables : rien déclaré.' };
    dit('Déclaration : enregistrement de ' + resume + '…');
    GM_setValue('decl_en_cours', JSON.stringify({ ticket: f.ticket, total: f.total, codes: codes.length, resume })); GM_setValue('decl_msg', '');
    alertes.length = 0; agit = true;
    const openO = W.open; W.open = function () { return null; };
    try { imp.click(); } finally { W.open = openO; }
    const actif = await attendre(() => !enr.disabled, 6000);
    if (!actif) { GM_setValue('decl_en_cours', ''); agit = false; return { etat: 'echec', message: '« Enregistrer » ne s’est pas activé après « Imprimer » : rien déclaré.' }; }
    enr.click();   // le SAIGIC affiche un message puis recharge la page : la suite est dans verifierDeclaration()
    await dodo(30000);
    return { etat: 'attente', message: 'Enregistrer cliqué ; le SAIGIC n’a pas rechargé la page en 30 s.' };
  }
  // Au rechargement qui suit « Enregistrer » : on relit la fiche, elle doit être vide
  async function verifierDeclaration(dit) {
    let info; try { info = JSON.parse(GM_getValue('decl_en_cours', '') || 'null'); } catch (e) { info = null; }
    if (!info) return false;
    GM_setValue('decl_en_cours', ''); const msg = GM_getValue('decl_msg', ''); GM_setValue('decl_msg', '');
    occupe = true; agit = true;
    let r;
    try {
      await preparerDeclaration(dit); const f = ficheLue();
      r = f.semaines.length
        ? { etat: 'echec', message: 'Enregistrer cliqué (' + info.resume + ') mais le SAIGIC affiche encore ' + f.total + ' kg à déclarer' + (msg ? ' · message : « ' + msg + ' »' : '') + '.' }
        : { etat: 'fait', message: 'DÉCLARATION FAITE sur le SAIGIC : ' + info.resume + (msg ? ' · message du SAIGIC : « ' + msg + ' »' : '') + ' · vérifié : plus rien à déclarer.' };
    } catch (e) { r = { etat: 'echec', message: 'Déclaration enregistrée (' + info.resume + ') mais vérification impossible : ' + (e && e.message || e) }; }
    finally { agit = false; occupe = false; }
    dit(r.message); try { await appeler('signe', { message: r.message.slice(0, 400) }); } catch (x) { /* ignoré */ }
    return true;
  }
  async function lancerDeclaration(manuel) {
    if (occupe) return; occupe = true; const etat = document.getElementById('sg-etat'); const dit = (m) => { if (etat) etat.textContent = m; };
    try {
      const r = await declarer(dit);
      dit(r.message); try { await appeler('signe', { message: r.message.slice(0, 400) }); } catch (x) { /* ignoré */ }
      if (r.etat === 'attente') dit(r.message);
    } catch (e) { dit('⚠ ' + (e && e.message || e)); try { await appeler('signe', { message: '⚠ Déclaration : ' + String(e && e.message || e).slice(0, 200) }); } catch (x) { /* ignoré */ } }
    finally { agit = false; occupe = false; }
  }

  // ---------- Panneau ----------
  // Panneau déplaçable : on le glisse par sa barre verte (en haut, en bas, à gauche, à droite) ; sa place est retenue ; double-clic sur la barre = retour en bas à droite
  function placer(p, x, y) {
    const W = window.innerWidth || 1200, H = window.innerHeight || 800;
    x = Math.max(0, Math.min(x, W - 80)); y = Math.max(0, Math.min(y, H - 40));
    p.style.left = x + 'px'; p.style.top = y + 'px'; p.style.right = 'auto'; p.style.bottom = 'auto'; return { x, y };
  }
  function rendreDeplacable(p) {
    const tete = p.firstElementChild; tete.style.cursor = 'move'; tete.style.userSelect = 'none'; 
    try { const pos = JSON.parse(GM_getValue('pos', 'null')); if (pos && typeof pos.x === 'number') placer(p, pos.x, pos.y); } catch (e) { /* ignoré */ }
    tete.addEventListener('mousedown', (ev) => {
      const r = p.getBoundingClientRect(); const dx = ev.clientX - r.left, dy = ev.clientY - r.top; let pos = null;
      const bouge = (m) => { pos = placer(p, m.clientX - dx, m.clientY - dy); };
      const fin = () => { document.removeEventListener('mousemove', bouge); document.removeEventListener('mouseup', fin); if (pos) { try { GM_setValue('pos', JSON.stringify(pos)); } catch (e) { /* ignoré */ } } };
      document.addEventListener('mousemove', bouge); document.addEventListener('mouseup', fin); ev.preventDefault();
    });
    tete.addEventListener('dblclick', () => { try { GM_setValue('pos', 'null'); } catch (e) { /* ignoré */ } ranger(p); });
  }
  const CSS = '#origen-saigic{position:fixed;z-index:99999;box-sizing:border-box;background:#fff;border:1px solid #cfdcd8;border-radius:14px;box-shadow:0 10px 30px rgba(14,59,54,.22);font:12.5px/1.4 "Segoe UI",Arial,sans-serif;color:#1E2B29;overflow:hidden}'
    + '#origen-saigic *{box-sizing:border-box}'
    + '#origen-saigic .sg-t{display:flex;align-items:center;gap:9px;padding:10px 12px;background:linear-gradient(135deg,#0E3B36,#1F6E5C);color:#fff;cursor:move;user-select:none}'
    + '#origen-saigic .sg-av{width:30px;height:30px;border-radius:50%;background:#fff;color:#0E3B36;font-weight:800;font-size:16px;display:flex;align-items:center;justify-content:center;flex:none}'
    + '#origen-saigic .sg-nom{font-weight:700;font-size:14px;line-height:1.1}#origen-saigic .sg-nom small{display:block;font-weight:400;opacity:.75;font-size:10.5px;margin-top:2px}'
    + '#origen-saigic .sg-min{margin-left:auto;cursor:pointer;width:24px;height:24px;border-radius:50%;background:rgba(255,255,255,.18);display:flex;align-items:center;justify-content:center;font-size:15px;line-height:1}'
    + '#origen-saigic .sg-c{padding:11px 12px 12px}'
    + '#origen-saigic .sg-pill{display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:10px;background:#EAF4F0;color:#0E3B36;font-weight:600;margin-bottom:9px}'
    + '#origen-saigic .sg-pill i{width:10px;height:10px;border-radius:50%;background:#22A06B;flex:none;box-shadow:0 0 0 3px rgba(34,160,107,.25)}'
    + '#origen-saigic .sg-pill.w{background:#EAF1FB;color:#1B4F9C}#origen-saigic .sg-pill.w i{background:#2F6FDB;box-shadow:0 0 0 3px rgba(47,111,219,.25);animation:sgp 1s infinite}'
    + '#origen-saigic .sg-pill.e{background:#FFF4DC;color:#8A5A00}#origen-saigic .sg-pill.e i{background:#E8A317;box-shadow:0 0 0 3px rgba(232,163,23,.28)}'
    + '#origen-saigic .sg-pill.x{background:#FDEBEA;color:#A52019}#origen-saigic .sg-pill.x i{background:#D93025;box-shadow:0 0 0 3px rgba(217,48,37,.25)}'
    + '@keyframes sgp{50%{opacity:.35}}'
    + '#origen-saigic .sg-b{display:flex;align-items:center;justify-content:center;gap:7px;width:100%;border:0;border-radius:10px;padding:9px 10px;margin-bottom:6px;font:600 12.5px "Segoe UI",Arial,sans-serif;cursor:pointer;color:#fff}'
    + '#origen-saigic .sg-b.v{background:#1F6E5C}#origen-saigic .sg-b.d{background:#B8720A}#origen-saigic .sg-b:hover{filter:brightness(1.08)}'
    + '#origen-saigic .sg-sw{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 2px;border-top:1px solid #EDF2F0;cursor:pointer}'
    + '#origen-saigic .sg-sw input{display:none}#origen-saigic .sg-sw b{position:relative;width:34px;height:19px;border-radius:19px;background:#C5CFCB;flex:none;transition:.15s}'
    + '#origen-saigic .sg-sw b:after{content:"";position:absolute;top:2px;left:2px;width:15px;height:15px;border-radius:50%;background:#fff;transition:.15s;box-shadow:0 1px 2px rgba(0,0,0,.3)}'
    + '#origen-saigic .sg-sw input:checked+b{background:#1F6E5C}#origen-saigic .sg-sw input:checked+b:after{left:17px}'
    + '#origen-saigic .sg-sw.es input:checked+b{background:#E8A317}'
    + '#origen-saigic .sg-lb{font-size:10.5px;text-transform:uppercase;letter-spacing:.6px;color:#7A8A86;margin:10px 0 4px;font-weight:700}'
    + '#origen-saigic #sg-etat{background:#F4F8F6;border-radius:8px;padding:7px 9px;font-size:11.5px;max-height:84px;overflow:auto;word-break:break-word}'
    + '#origen-saigic #sg-hist{margin:0;padding:0;list-style:none;font-size:11px;color:#4D5E5A;max-height:110px;overflow:auto}#origen-saigic #sg-hist li{padding:3px 0;border-bottom:1px dashed #E1E9E6}#origen-saigic #sg-hist time{color:#9AA8A4;margin-right:5px}'
    + '#origen-saigic .sg-foot{margin-top:8px;font-size:10px;color:#9AA8A4;text-align:center}'
    + '#origen-saigic.reduit{border-radius:22px}#origen-saigic.reduit .sg-c{display:none}#origen-saigic.reduit .sg-t{padding:7px 10px}';
  function classer(m) {
    m = String(m || '');
    if (/⚠|échec|refus|erreur|impossible|encore /i.test(m)) return ['x', 'À vérifier'];
    if (/traitement|lecture|contrôle|enregistrement|choix du produit|j’ouvre|le robot/i.test(m) && occupe) return ['w', 'Au travail…'];
    if (/^ESSAI/.test(m)) return ['e', 'Essai à blanc'];
    if (/d[ée]claration faite|fait sur le saigic|approuvé sur|contesté sur/i.test(m)) return ['', 'Terminé'];
    return ['', essaiActif() ? 'Prêt · essai à blanc' : 'Prêt · mode réel'];
  }
  function ranger(p) {
    // Case compacte rangée dans la marge libre à droite de la page (entre le contenu et le bord de la fenêtre)
    const vw = window.innerWidth || 1200; const c = document.querySelector('.body-content, body > .container, .container'); const r = c ? c.getBoundingClientRect() : null;
    const marge = r ? vw - r.right : 0; const large = Math.max(216, Math.min(268, marge - 16));
    p.style.width = large + 'px'; p.style.right = '8px'; p.style.left = 'auto'; p.style.bottom = 'auto'; p.style.top = '112px';
  }
  function panneau() {
    if (document.getElementById('origen-saigic')) return;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    const p = document.createElement('div'); p.id = 'origen-saigic';
    p.innerHTML = '<div class="sg-t" title="Glisse pour déplacer · double-clic = ranger à droite"><div class="sg-av">I</div><div class="sg-nom">Isaiah<small>Robot SAIGIC · v' + VERSION + '</small></div><div class="sg-min" id="sg-min" title="Réduire / agrandir">–</div></div>'
      + '<div class="sg-c">'
      + '<input id="sg-token" placeholder="Code de liaison (ORIGEN › Déclaration › Saisie OBC › 🔑)" style="display:none;width:100%;border:1px solid #bbb;border-radius:8px;padding:7px;font-size:12px;margin-bottom:8px">'
      + '<div class="sg-pill" id="sg-pill"><i></i><span id="sg-pt">Prêt</span></div>'
      + '<button class="sg-b v" id="sg-go">▶ Valider les pesées</button>'
      + '<button class="sg-b d" id="sg-decl">📦 Déclarer les achats brousse</button>'
      + '<label class="sg-sw"><span>🔄 Tours auto · 5 min</span><input type="checkbox" id="sg-tours"><b></b></label>'
      + '<label class="sg-sw"><span>📦 Déclarer après validation</span><input type="checkbox" id="sg-auto-decl"><b></b></label>'
      + '<label class="sg-sw es"><span>🧪 Essai à blanc</span><input type="checkbox" id="sg-essai"><b></b></label>'
      + '<div class="sg-lb">Dernier message</div><div id="sg-etat">Isaiah règle seul les filtres (CACAO, « A Valider », 100 lignes) : laisse la page ouverte.</div>'
      + '<div class="sg-lb">Historique</div><ul id="sg-hist"></ul>'
      + '<div class="sg-foot">Glisse l’en-tête pour déplacer · double-clic = ranger</div></div>';
    document.body.appendChild(p);
    let pos = null; try { pos = JSON.parse(GM_getValue('pos', 'null')); } catch (e) { pos = null; }
    if (!(pos && typeof pos.x === 'number')) ranger(p);
    rendreDeplacable(p);
    window.addEventListener('resize', () => { let q = null; try { q = JSON.parse(GM_getValue('pos', 'null')); } catch (e) { /* ignoré */ } if (!(q && typeof q.x === 'number')) ranger(p); });
    const cD = p.querySelector('#sg-auto-decl'); cD.checked = GM_getValue('declarer', 'oui') !== 'non'; cD.onchange = () => GM_setValue('declarer', cD.checked ? 'oui' : 'non');
    const cT = p.querySelector('#sg-tours'), cE = p.querySelector('#sg-essai'), tok = p.querySelector('#sg-token');
    cT.checked = GM_getValue('tours', 'non') === 'oui'; cE.checked = essaiActif();
    cT.onchange = () => GM_setValue('tours', cT.checked ? 'oui' : 'non');
    const maj = () => { const e = document.getElementById('sg-etat'), pl = p.querySelector('#sg-pill'), pt = p.querySelector('#sg-pt'); const [c, t] = classer(e && e.textContent); pl.className = 'sg-pill' + (c ? ' ' + c : ''); pt.textContent = t; };
    cE.onchange = () => {
      if (!cE.checked && !(confirmOrig || confirm)('Passer en MODE RÉEL ?\n\nIsaiah approuvera, contestera et déclarera vraiment sur le SAIGIC ce que tu demandes dans ORIGEN.')) { cE.checked = true; return; }
      GM_setValue('essai', cE.checked ? 'oui' : 'non'); maj();
    };
    if (!GM_getValue('token', '')) tok.style.display = '';
    tok.onchange = () => { GM_setValue('token', tok.value.trim()); tok.style.display = 'none'; };
    // état et historique tirés du message courant
    const etat = p.querySelector('#sg-etat'), hist = p.querySelector('#sg-hist'); let dernier = '';
    new MutationObserver(() => {
      maj(); const m = (etat.textContent || '').trim(); if (!m || m === dernier || /^Isaiah règle seul/.test(m)) return; dernier = m;
      const li = document.createElement('li'); li.innerHTML = '<time>' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) + '</time>'; li.appendChild(document.createTextNode(m.length > 110 ? m.slice(0, 110) + '…' : m));
      hist.insertBefore(li, hist.firstChild); while (hist.children.length > 6) hist.removeChild(hist.lastChild);
    }).observe(etat, { childList: true, characterData: true, subtree: true });
    maj();
    const reduire = (v) => { p.classList.toggle('reduit', v); p.querySelector('#sg-min').textContent = v ? '+' : '–'; try { GM_setValue('reduit', v ? 'oui' : 'non'); } catch (e) { /* ignoré */ } };
    p.querySelector('#sg-min').onclick = (ev) => { ev.stopPropagation(); reduire(!p.classList.contains('reduit')); };
    reduire(GM_getValue('reduit', 'non') === 'oui');
    const bGo = p.querySelector('#sg-go'), bDecl = p.querySelector('#sg-decl');
    if (surDecl()) { bGo.style.display = 'none'; cT.parentNode.style.display = 'none'; cD.parentNode.style.display = 'none'; }
    bGo.onclick = () => tour(true);
    bDecl.onclick = () => { if (surDecl()) lancerDeclaration(true); else { GM_setValue('decl_manuel', 'oui'); location.href = PAGE_DECL; } };
  }

  function demarrer() {
    panneau();
    if (surDecl()) {
      const etat = document.getElementById('sg-etat'); const dit = (m) => { if (etat) etat.textContent = m; };
      dit('Écran de déclaration ouvert. Clique « Déclarer les achats brousse maintenant » (essai à blanc : rien n’est enregistré).');
      setInterval(() => { if (GM_getValue('token', '') && !occupe) appeler('signe', { message: 'Page de déclaration ouverte' }).catch(() => {}); }, 60 * 1000);
      setTimeout(async () => {
        try {
          if (await verifierDeclaration(dit)) { await dodo(3000); if (GM_getValue('decl_auto', '') === 'oui') { GM_setValue('decl_auto', ''); location.href = PAGE_VALID; } return; }
          if (GM_getValue('decl_auto', '') === 'oui' || GM_getValue('decl_manuel', '') === 'oui') {
            const retour = GM_getValue('decl_auto', '') === 'oui'; GM_setValue('decl_auto', ''); GM_setValue('decl_manuel', '');
            await lancerDeclaration(false);
            if (retour && !GM_getValue('decl_en_cours', '')) { await dodo(3000); location.href = PAGE_VALID; }
          }
        } catch (e) { dit('⚠ ' + (e && e.message || e)); }
      }, 1500);
      return;
    }
    let essais = 0; const t = setInterval(() => { if (accrocher() || ++essais > 40) clearInterval(t); }, 500);
    setInterval(() => { if (GM_getValue('tours', 'non') === 'oui' && GM_getValue('token', '') && !occupe && document.visibilityState === 'visible') tour(false); }, 5 * 60 * 1000);
    setInterval(() => { if (GM_getValue('token', '') && !occupe) appeler('signe', { message: 'Page ouverte' }).catch(() => {}); }, 60 * 1000);
  }
  if (typeof module !== 'undefined') module.exports = { nb, statutDe };
  else demarrer();
})();
