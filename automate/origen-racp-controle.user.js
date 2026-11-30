// ==UserScript==
// @name         ORIGEN ↔ RACP (contrôle des déclarations MultiTrace)
// @namespace    https://nabiouague-cpu.github.io/eco-traca/
// @version      0.1.1
// @description  Lit les transactions affichées dans MultiTrace (RACP), les compare avec ORIGEN (poids net payé, coopérative, date, doublons, annulations) et dit quelles lignes valider. Lecture seule : ne clique jamais sur Confirmer/Rejeter.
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
  const VERSION = '0.1.1';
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
        else erreurs.push('Volume : RACP ' + fmt(g.net) + ' kg ≠ ORIGEN ' + fmt(o.net) + ' kg net payé (écart ' + (ecart > 0 ? '+' : '') + fmt(ecart) + ' kg)');
      } else if (Math.abs(ecart) > 0) { arrondi = true; examiner.push('Écart d’arrondi de ' + (ecart > 0 ? '+' : '') + ecart + ' kg (RACP ' + fmt(g.net) + ' / ORIGEN ' + fmt(o.net) + ')'); }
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
      else if (examiner.length) { v.niveau = arrondi && examiner.length === 1 ? 'arrondi' : 'examiner'; v.raisons = examiner; }
      else { v.niveau = 'ok'; v.raisons = ['Conforme à ORIGEN : ' + fmt(o.net) + ' kg net payé, ' + o.coop + ', livraison du ' + o.date]; }
      v.usd = usd(o.net);
    });
    return { verdicts, groupes };
  }

  function manquants(lignes, camionsRA) {
    const presents = {}; lignes.forEach((l) => { if (/^Vendre$/i.test(l.activite) && ['A confirmer', 'Confirmé'].indexOf(l.statut) >= 0) presents[l.refVendeur] = true; });
    return (camionsRA || []).filter((c) => !presents[c.connaissement]);
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { evaluer, manquants }; }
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
      out.push({ tr: r, id, activite: txt(c[2]), statut: txt(c[3]), de: nomSans(c[4]), refVendeur: div(c[4]), vers: nomSans(c[5]), refAcheteur: div(c[5]), rapportePar: txt(c[6]), sousProduit: txt(c[8]), volume: num(txt(c[10])), date: txt(c[12]) });
    });
    return out;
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

  function panneau() {
    if (document.getElementById('origen-racp')) return document.getElementById('origen-racp');
    const p = document.createElement('div'); p.id = 'origen-racp';
    p.style.cssText = 'position:fixed;right:12px;bottom:12px;width:420px;max-height:80vh;overflow:auto;z-index:99999;background:#fff;border:2px solid #0E3B36;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.3);font:12px/1.4 Arial,sans-serif;color:#1E2B29;';
    p.innerHTML = '<div style="background:#0E3B36;color:#fff;padding:8px 10px;font-weight:bold;display:flex;justify-content:space-between;align-items:center"><span>ORIGEN ↔ RACP — contrôle des déclarations <small style="font-weight:normal;opacity:.7">v' + VERSION + '</small></span><span id="or-min" style="cursor:pointer;padding:0 6px">–</span></div>'
      + '<div id="or-corps" style="padding:10px">'
      + '<input id="or-token" placeholder="Code de liaison (ORIGEN › Saisie OBC › 🔑) — une seule fois" style="width:100%;box-sizing:border-box;border:1px solid #cfd8d4;border-radius:6px;padding:5px;margin-bottom:6px;font:12px monospace;display:none">'
      + '<div style="display:flex;gap:6px;flex-wrap:wrap"><button id="or-go" style="flex:1;background:#1F6E5C;color:#fff;border:0;border-radius:6px;padding:7px;cursor:pointer;font-weight:bold">Contrôler les lignes affichées</button>'
      + '<button id="or-man" style="background:#fff;border:1px solid #1F6E5C;color:#1F6E5C;border-radius:6px;padding:7px;cursor:pointer">Camions RA manquants</button>'
      + '<button id="or-copy" style="background:#fff;border:1px solid #999;border-radius:6px;padding:7px;cursor:pointer">Copier</button></div>'
      + '<div style="margin-top:6px;color:#5B6B68;font-size:11px">Lecture seule : ne clique jamais sur Confirmer ni Rejeter. Astuce : filtre le statut « À confirmer » et affiche 100 lignes.</div>'
      + '<div id="or-res" style="margin-top:8px"></div></div>';
    document.body.appendChild(p);
    p.querySelector('#or-min').onclick = () => { const c = p.querySelector('#or-corps'); c.style.display = c.style.display === 'none' ? '' : 'none'; };
    p.querySelector('#or-go').onclick = controler; p.querySelector('#or-man').onclick = chercherManquants;
    p.querySelector('#or-copy').onclick = () => { try { navigator.clipboard.writeText(dernierRapport); p.querySelector('#or-res').insertAdjacentHTML('afterbegin', '<div style="color:#1F6E5C">Rapport copié.</div>'); } catch (e) { /* ignoré */ } };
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
    const cpt = { ok: 0, arrondi: 0, examiner: 0, erreur: 0, clos: 0, hors: 0 }; let volOK = 0;
    lignes.forEach((l) => {
      const v = ev.verdicts[l.id]; cpt[v.niveau]++;
      l.tr.style.background = COUL[v.niveau] || ''; l.tr.title = LIB[v.niveau] + ' — ' + v.raisons.join(' | ');
      if ((v.niveau === 'ok' || v.niveau === 'arrondi') && l.statut === 'A confirmer') volOK += l.volume;
    });
    const aConf = lignes.filter((l) => l.statut === 'A confirmer');
    const lig = []; lig.push('Contrôle du ' + new Date().toLocaleString('fr-FR') + ' — ' + lignes.length + ' ligne(s) lues, ' + aConf.length + ' « A confirmer »');
    ['erreur', 'examiner', 'arrondi', 'ok'].forEach((n) => {
      lignes.filter((l) => ev.verdicts[l.id].niveau === n && l.statut === 'A confirmer').forEach((l) => lig.push(LIB[n] + ' | ' + l.id + ' | ' + l.refVendeur + ' | ' + l.refAcheteur + ' | ' + fmt(l.volume) + ' kg | ' + ev.verdicts[l.id].raisons.join(' ; ')));
    });
    lignes.filter((l) => l.statut !== 'A confirmer' && ['erreur', 'examiner'].indexOf(ev.verdicts[l.id].niveau) >= 0).forEach((l) => lig.push('(déjà ' + l.statut + ') ' + LIB[ev.verdicts[l.id].niveau] + ' | ' + l.id + ' | ' + l.refVendeur + ' | ' + ev.verdicts[l.id].raisons.join(' ; ')));
    dernierRapport = lig.join('\n');
    const bloc = (n) => lignes.filter((l) => ev.verdicts[l.id].niveau === n && (l.statut === 'A confirmer' || n === 'erreur' || n === 'examiner')).map((l) => '<div style="border-left:4px solid ' + ({ ok: '#2E7D46', arrondi: '#7aa63c', examiner: '#B8720A', erreur: '#B3261E' }[n]) + ';background:' + COUL[n] + ';margin:3px 0;padding:4px 6px"><b>' + esc(l.refVendeur) + '</b> · ' + esc(l.refAcheteur) + ' · ' + fmt(l.volume) + ' kg · n° ' + l.id + (l.statut !== 'A confirmer' ? ' <i>(' + esc(l.statut) + ')</i>' : '') + '<br><span style="color:#444">' + esc(ev.verdicts[l.id].raisons.join(' ; ')) + '</span></div>').join('');
    const okLignes = lignes.filter((l) => ['ok', 'arrondi'].indexOf(ev.verdicts[l.id].niveau) >= 0 && l.statut === 'A confirmer');
    dire('<div style="font-weight:bold;margin-bottom:4px">'
      + '<span style="color:#2E7D46">✅ ' + (cpt.ok + cpt.arrondi) + ' à valider</span> · <span style="color:#B8720A">⚠ ' + cpt.examiner + ' à examiner</span> · <span style="color:#B3261E">❌ ' + cpt.erreur + ' erreur(s)</span></div>'
      + '<div style="color:#5B6B68;margin-bottom:6px">Sur les lignes « A confirmer » sûres : ' + fmt(volOK) + ' kg, prime attendue ≈ ' + usd(volOK).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0') + ' USD (' + fmt(volOK * PRIME_FCFA_KG) + ' FCFA à ' + PRIME_FCFA_KG + ' F/kg, soit ' + PRIME_USD_TONNE + ' USD/tonne). La liste ne contient pas le montant en USD : il est recalculé ici.</div>'
      + bloc('erreur') + bloc('examiner') + bloc('arrondi')
      + (okLignes.length ? '<details style="margin-top:4px"><summary style="cursor:pointer;color:#2E7D46">✅ ' + okLignes.length + ' ligne(s) conformes à valider</summary>' + okLignes.map((l) => '<div style="padding:2px 6px">' + esc(l.refVendeur) + ' · ' + esc(l.refAcheteur) + ' · ' + fmt(l.volume) + ' kg · n° ' + l.id + '</div>').join('') + '</details>' : '')
      + '<div style="margin-top:6px;color:#777;font-size:11px">' + cpt.clos + ' ligne(s) annulée(s)/rejetée(s)/retirée(s), ' + cpt.hors + ' hors contrôle (ventes de lots aux clients, remboursements). Les lignes sont colorées dans le tableau ; survole une ligne pour voir la raison.</div>');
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
