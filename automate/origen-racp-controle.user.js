// ==UserScript==
// @name         Elijah — contrôle des déclarations RACP (ORIGEN)
// @namespace    https://nabiouague-cpu.github.io/eco-traca/
// @version      0.5.10
// @description  Fait des tours réguliers sur MultiTrace (RACP), envoie ses verdicts à ORIGEN (onglet Déclaration) et confirme sur RACP uniquement les lignes que Nabi a demandées. Lit les transactions affichées dans MultiTrace (RACP), ouvre leur détail et les compare avec ORIGEN selon le guide de déclaration (poids net payé, prime, code RA, camion/remorque, dates, pièces jointes, doublons) et dit quelles lignes valider. Lecture seule : ne clique jamais sur Confirmer/Rejeter.
// @author       ECORIGINE — ORIGEN
// @match        https://portal.ra.org/*
// @updateURL    https://nabiouague-cpu.github.io/eco-traca/automate/origen-racp-controle.user.js
// @downloadURL  https://nabiouague-cpu.github.io/eco-traca/automate/origen-racp-controle.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_openInTab
// @grant        unsafeWindow
// @grant        GM_notification
// @connect      sfjvtwzrnzjvyhfqxswm.supabase.co
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  const VERSION = '0.5.10';
  const API = 'https://sfjvtwzrnzjvyhfqxswm.supabase.co/functions/v1/multitrace-controle';
  const API2 = 'https://sfjvtwzrnzjvyhfqxswm.supabase.co/functions/v1/racp-declarations';   // tours, ordres de validation
  const PHRASE_PRIME = 'Prime utilisée pour la déclaration : 121,06 USD/t (= 70 FCFA/kg), au taux du 1er octobre 2026 : 1 USD = 578,248 FCFA.';  // doit figurer dans le commentaire de la déclaration (demande de Nabi, 30/11)
  const PRIME_USD_TONNE = 121.06, PRIME_FCFA_KG = 70;  // prime = 121,06 USD/tonne (= 70 F/kg au cours du 01/10/2026) — vérifié sur RACP : 42 073 kg → 5 093,36 USD
  // Campagne démarrée le 1er septembre 2026 — décision convenue par téléphone avec Nabi et confirmée par Sucden (mails du 29/12/2026) :
  // taux EUR/USD du 01/09/2026 = 1,1602 ; parité fixe 1 EUR = 655,957 FCFA ; primes à déclarer : 123,81 USD/t (= 70 FCFA/kg, exact 123,8099) et 127,35 USD/t (= 72 FCFA/kg, exact 127,3474).
  // Règle : si la phrase du commentaire cite 70 et/ou 72 FCFA/kg ET septembre 2026, elle passe ; la prime déclarée doit alors correspondre (à ±1 %, pour les arrondis) à l'un des taux cités.
  const EURUSD_SEPT = 1.1602, PARITE_XOF = 655.957;
  const usdTSept = (fcfaKg) => fcfaKg * 1000 * EURUSD_SEPT / PARITE_XOF;               // 70 → 123,8099 ; 72 → 127,3474
  const primeSept = (kg, fcfaKg) => Math.round(kg / 1000 * usdTSept(fcfaKg) * 100) / 100;
  const tauxSeptCites = (txt) => { const t = NS(txt); if (!/SEPTEMBRE2026|092026/.test(t)) return []; return [70, 72].filter((r) => t.indexOf(r + 'FCFAKG') >= 0); };
  const TOLERANCE_KG = 1;                              // écart d'arrondi accepté (le poids net payé est exact, RACP arrondit parfois d'1 kg)

  const N = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  // Comparaison sans espaces : « USD/T(=70FCFA/KG) » et « USD/t (= 70 FCFA/kg) » sont la même phrase (demande de Nabi, 21/12)
  const NS = (s) => N(s).replace(/ /g, '');
  const num = (s) => { const v = parseFloat(String(s || '').replace(/[\s ]/g, '').replace(/,/g, '')); return isNaN(v) ? 0 : v; };
  const fmt = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const usd = (kg) => Math.round(kg * PRIME_USD_TONNE / 1000 * 100) / 100;
  const EST_CONNAISSEMENT = /^SC\d{5,7}-\d{4}-\d+-\d+$/i;

  // ---------- RECONNAISSANCE SOUPLE DU NOM D'UNE COOPÉRATIVE (demande de Nabi, 13/12) ----------
  // Le nom dans ORIGEN peut différer de celui de RACP (ex. « SCOOPS-REUSSITE » / « Société Coopérative Réussite Simplifié (SCRSCOOPS) » / « SCR SCOOPS »).
  // On accepte dès qu'une ressemblance logique existe : un mot distinctif commun (à une faute près, singulier/pluriel), ou un mot collé dans l'autre (SCOOPS dans SCRSCOOPS).
  // Les mots génériques (coopérative, société, scoops, ca…) ne suffisent pas seuls, sauf si le nom n'a rien d'autre. Le numéro de connaissement reste la clé qui identifie le camion.
  const MOTS_GENERIQUES = new Set(['COOP', 'COOPS', 'COOPERATIVE', 'COOPERATIVES', 'SOCIETE', 'SOC', 'SCOOP', 'SCOOPS', 'SCOOPSCA', 'SCOOPCA', 'CA', 'SC', 'SA', 'SARL', 'SCA', 'SCR', 'SIMPLIFIE', 'SIMPLIFIEE', 'SIMPLIFIES', 'DE', 'DU', 'DES', 'LA', 'LE', 'LES', 'ET', 'D', 'L', 'AGRICOLE', 'AGRICOLES', 'GROUPEMENT', 'GROUPE', 'UNION', 'PRODUCTEURS', 'PRODUCTEUR', 'CACAO', 'CACAOYERS', 'CAFE', 'CAFECACAO', 'COOPCA', 'ECORIGINE']);
  const racine = (t) => { t = String(t || '').replace(/(.)\1+/g, '$1'); return t.length > 4 ? t.replace(/[SXE]$/, '') : t; };
  const dist1 = (a, b) => { if (a === b) return true; if (Math.abs(a.length - b.length) > 1) return false; let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1); return a.length > b.length ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i); };
  const motsDe = (s) => { const t = N(s).split(' ').filter((x) => x.length >= 3); const d = t.filter((x) => !MOTS_GENERIQUES.has(x)); return (d.length ? d : t).map(racine); };
  const motsProches = (x, y) => x === y || (Math.min(x.length, y.length) >= 4 && (x.indexOf(y) === 0 || y.indexOf(x) === 0)) || (Math.min(x.length, y.length) >= 5 && dist1(x, y)) || (Math.min(x.length, y.length) >= 5 && (x.indexOf(y) >= 0 || y.indexOf(x) >= 0));
  // Mémoire des correspondances confirmées par Nabi dans ORIGEN (table racp_alias_coop) : nom vu sur RACP (normalisé) → noms ORIGEN (normalisés). Rechargée à chaque tour.
  let ALIAS = {};
  function chargerAlias(liste) {
    const a = {}; (Array.isArray(liste) ? liste : []).forEach((x) => { const k = N(x && x.nom_racp), v = N(x && x.nom_origen); if (k && v) (a[k] = a[k] || []).push(v); });
    ALIAS = a; return Object.keys(a).length;
  }
  function memeCoop(nomsRacp, nomsOrigen) {
    const A = (nomsRacp || []).map(N).filter(Boolean), B = (nomsOrigen || []).map(N).filter(Boolean);
    // 1. correspondance confirmée par Nabi : elle prime sur toute ressemblance
    if (A.some((a) => (ALIAS[a] || []).some((v) => B.some((b) => b === v || (v.length > 4 && b.length > 4 && (b.indexOf(v) >= 0 || v.indexOf(b) >= 0)))))) return true;
    return A.some((a) => B.some((b) => {
      if (a === b || (a.length > 4 && b.length > 4 && (a.indexOf(b) >= 0 || b.indexOf(a) >= 0))) return true;
      const ma = motsDe(a), mb = motsDe(b);
      return ma.some((x) => mb.some((y) => motsProches(x, y)));
    }));
  }

  // ---------- LOGIQUE (pure, testable) ----------
  // lignes : [{ id, activite, statut, de, refVendeur, vers, refAcheteur, rapportePar, sousProduit, volume, date }]
  // camions : camions d'ORIGEN (action « camions »)
  // Retourne { verdicts: { id: {niveau, raisons[], usd} }, groupes: { connaissement: {...} } }
  // niveau : 'ok' (valider) · 'arrondi' (valider, écart d'1 kg) · 'examiner' · 'erreur' · 'hors' (pas un camion) · 'clos' (annulé / rejeté / retiré)
  function evaluer(lignes, camions, coopsCampagne) {
    // coopsCampagne : noms (normalisés) des coopératives qui ont déchargé cette campagne selon ORIGEN ; null = liste indisponible, pas de filtre
    const dansCampagne = (nom) => { const a = N(nom); return !coopsCampagne || !a || coopsCampagne.some((n) => n === a || (a.length > 4 && n.length > 4 && (n.indexOf(a) >= 0 || a.indexOf(n) >= 0))) || memeCoop([nom], coopsCampagne); };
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
      if (!estCamion && /^Vendre$/i.test(l.activite) && l.statut === 'A confirmer' && /ECORIGINE/i.test(l.vers || '') && !/ECORIGINE/i.test(l.de || '')) {
        v.niveau = 'erreur'; v.raisons.push('Déclaration d’une coopérative vers ECORIGINE sans numéro de connaissement valide : référence vendeur « ' + (l.refVendeur || '(vide)') + ' » (attendu : SCxxxxxx-2026-2-n). La coopérative doit corriger la référence.');
        return;
      }
      if (!estCamion) { v.raisons.push(/Remboursement/i.test(l.activite) ? 'Remboursement de volume : hors contrôle des camions' : 'Pas un camion de coopérative (vente de lot à un client ?) : hors contrôle'); return; }
      if (/Annuler la Transaction/i.test(l.activite)) { v.raisons.push(l.statut === 'Annulé' ? 'Annulation passée (comptée dans le net du connaissement)' : 'Annulation « ' + l.statut + ' » : sans effet'); v.niveau = 'clos'; return; }
      if (!/^Vendre$/i.test(l.activite)) { v.raisons.push('Activité « ' + l.activite + ' » : hors contrôle'); return; }
      if (actifs.indexOf(l.statut) < 0) { v.niveau = 'clos'; v.raisons.push('Ligne « ' + l.statut + ' » : rien à valider'); return; }
      // Décision de Nabi (02/12) : une ligne déjà validée sur RACP n'est plus contrôlée ; elle compte seulement comme volume validé.
      if (l.statut === 'Confirmé') { v.niveau = 'ok'; v.raisons.push('Déjà validée sur RACP : plus de contrôle (volume compté comme validé)'); v.usd = usd(l.volume); return; }

      const g = groupes[l.refVendeur]; const ori = parConn[l.refVendeur] || [];
      const erreurs = [], examiner = [];
      if (!ori.length) {
        const an = /^SC\d+-(\d{4})-/i.exec(l.refVendeur || '');
        if (an && Number(an[1]) < 2026) { v.niveau = 'hors'; v.raisons.push('Campagne précédente (' + an[1] + ') : ORIGEN ne suit que la campagne 2026-2027, hors contrôle'); return; }
        if (!dansCampagne(l.de)) { v.niveau = 'hors'; v.raisons.push('Coopérative « ' + l.de + ' » : aucune livraison cette campagne dans ORIGEN, hors contrôle'); return; }
        v.niveau = 'erreur'; v.raisons.push('Connaissement inconnu d’ORIGEN (ou sans poids net payé)'); return;
      }
      const o = ori[0];
      if (ori.length > 1) examiner.push('ORIGEN a ' + ori.length + ' camions avec ce n° de connaissement');
      // 1. volume : net du connaissement dans RACP (ventes actives − annulations passées) contre poids net payé d'ORIGEN
      const ecart = g.net - o.net;
      let arrondi = false, noteArrondi = '';
      if (Math.abs(ecart) > TOLERANCE_KG) {
        const k = o.net > 0 ? g.net / o.net : 0;
        if (g.ventes.length > 1 && Math.abs(k - Math.round(k)) < 0.01 && Math.round(k) >= 2) erreurs.push('Doublon : ' + g.ventes.length + ' ventes actives (' + fmt(g.net) + ' kg déclarés = ' + Math.round(k) + ' × ORIGEN)');
        else erreurs.push('Volume : RACP ' + fmt(g.net) + ' kg ≠ ORIGEN ' + fmt(o.net) + ' kg net payé (écart ' + (ecart > 0 ? '+' : '') + fmt(ecart) + ' kg)' + conseilTicket(o));
      } else if (Math.abs(ecart) > 0) { arrondi = true; noteArrondi = 'écart d\u2019arrondi toléré de ' + (ecart > 0 ? '+' : '') + ecart + ' kg (RACP ' + fmt(g.net) + ' / ORIGEN ' + fmt(o.net) + ')'; }
      else if (g.ventes.length > 1) examiner.push(g.ventes.length + ' ventes pour ce connaissement mais annulation(s) passée(s) : net conforme (' + fmt(g.net) + ' kg)');
      // 2. coopérative
      const acheteurRef = N(l.refAcheteur), nom = N(o.coop), complet = N(o.coop_complet);
      // le nom côté RACP peut être écrit autrement que dans ORIGEN : on compare le nom complet de la coopérative (« de ») ET la référence acheteur, avec une reconnaissance souple
      const memeNomRacp = acheteurRef === nom || (acheteurRef && (complet.indexOf(acheteurRef) >= 0 || acheteurRef.indexOf(nom) >= 0)) || memeCoop([l.de, l.refAcheteur], [o.coop, o.coop_complet, o.fournisseur]);
      if (nom && (acheteurRef || N(l.de)) && !memeNomRacp) erreurs.push('Coopérative : RACP « ' + (l.refAcheteur || l.de) + ' » ≠ ORIGEN « ' + o.coop + ' »');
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
      else { v.niveau = arrondi ? 'arrondi' : 'ok'; v.raisons = ['Conforme à ORIGEN : ' + fmt(o.net) + ' kg net payé, ' + o.coop + ', livraison du ' + o.date + (arrondi ? ' — ' + noteArrondi : '')]; }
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
    // Reconnaissance souple (13/12) : le nom RACP peut différer de celui d'ORIGEN ; on regarde ensemble le nom du vendeur, la référence acheteur et le nom de la ligne
    const memeNom = (a) => { const x = N(a); return !!x && (noms.some((n) => n === x || (x.length > 4 && (n.indexOf(x) >= 0 || x.indexOf(n) >= 0))) || memeCoop([a, d.vendeurNom, d.acheteurRef, l && l.de], noms)); };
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
    // Plaques (GSCN) : volontairement non contrôlées (décision de Nabi, 30/11 : seuls comptent connaissement, volume, coopérative, prime)
    ctrl(d.connaissementC === conn, 'Connaissement (C) = ' + conn, 'Connaissement (C) « ' + d.connaissementC + ' » ≠ ' + conn);
    ctrl(d.dateEnvoi === o.date, 'Date d’envoi = date du connaissement (' + d.dateEnvoi + ')', 'Date d’envoi ' + d.dateEnvoi + ' ≠ date du connaissement ORIGEN ' + o.date);
    // Produit
    ctrl(/^cacao$/i.test(d.produit), 'Produit : Cacao', 'Produit « ' + d.produit + ' » au lieu de Cacao');
    ctrl(/non applicable/i.test(d.variete) && /non applicable/i.test(d.classification), 'Variété et classification : Non applicable', 'Variété « ' + d.variete + ' » / classification « ' + d.classification + ' » : attendu « Non applicable »');
    const ecVol = Math.round(d.volume) - o.net;   // 13/12 : le Conseil enregistre parfois un poids théorique (tare 0,67 kg/sac) : ±1 kg d'écart est toléré (arrondi)
    ctrl(Math.abs(ecVol) <= TOLERANCE_KG, ecVol === 0 ? 'Volume commercé = poids net payé (' + fmt(o.net) + ' kg)' : 'Volume commercé ' + fmt(d.volume) + ' kg : écart d\u2019arrondi toléré de ' + (ecVol > 0 ? '+' : '') + ecVol + ' kg avec le poids net payé ' + fmt(o.net) + ' kg', 'Volume commercé ' + fmt(d.volume) + ' kg ≠ poids net payé ORIGEN ' + fmt(o.net) + ' kg' + conseilTicket(o));
    if (o.ticket_net !== null && o.ticket_net !== undefined && Math.abs(o.ticket_net - o.net) > TOLERANCE_KG) E.push('Dans ORIGEN, le poids net payé (' + fmt(o.net) + ' kg) ≠ poids du ticket de pesée (' + fmt(o.ticket_net) + ' kg) : corriger ORIGEN d’abord');
    ctrl(/volume certif/i.test(d.produitLigne) && /s[eé]ch/i.test(d.produitLigne) && /identity preserved/i.test(d.produitLigne), 'Ligne produit : volume certifié, fèves séchées, Identity Preserved', 'Ligne produit « ' + d.produitLigne + ' » ≠ volume certifié / fèves de cacao séchées / Identity Preserved');
    ctrl(/identity preserved|segregated|identit/i.test(d.niveau), 'Niveau de traçabilité : ' + d.niveau, 'Niveau de traçabilité « ' + d.niveau + ' » : attendu Segregated ou Identité Préservée');
    // Empreinte : prime = 121,06 USD/tonne sur le poids net payé
    const attendu = usd(d.volume);
    const cites = tauxSeptCites(d.commentaire); let primeSeptOk = null;
    if (cites.length) {
      const att = cites.map((r) => primeSept(d.volume, r));
      const bon = d.premium !== null && att.some((x) => Math.abs(d.premium - x) <= Math.max(0.02, x * 0.01));
      const montantOct = d.premium !== null && Math.abs(d.premium - attendu) <= 0.011;   // le montant est celui d'octobre alors que la phrase cite septembre
      ctrl(bon, 'Prime ' + d.premium + ' USD = taux du 1er septembre 2026 (' + cites.map((r) => r + ' FCFA/kg ≈ ' + usdTSept(r).toFixed(2) + ' USD/t').join(' ou ') + ') × ' + fmt(d.volume) + ' kg', montantOct ? 'Prime ' + d.premium + ' USD calculée au taux du 1er octobre 2026 (' + PRIME_USD_TONNE + ' USD/t × ' + fmt(d.volume) + ' kg) mais le commentaire cite le taux du 1er septembre 2026 : attendu ' + att.map((x) => x.toFixed(2)).join(' ou ') + ' USD' : 'Prime ' + d.premium + ' USD ≠ attendu ' + att.map((x) => x.toFixed(2)).join(' ou ') + ' USD (' + cites.map((r) => r + ' FCFA/kg ≈ ' + usdTSept(r).toFixed(2) + ' USD/t').join(' ou ') + ' au taux du 1er septembre 2026 × ' + fmt(d.volume) + ' kg déclarés)');
      if (bon) primeSeptOk = d.premium;
    } else {
      const okOct = d.premium !== null && Math.abs(d.premium - attendu) <= 0.011;
      const tauxMontant = okOct || d.premium === null ? [] : [70, 72].filter((r) => { const x = primeSept(d.volume, r); return Math.abs(d.premium - x) <= 0.05; });   // le montant correspond (à 5 centimes près : un montant simplement faux n'est pas pris pour un taux de septembre) au taux de septembre (70 ou 72 FCFA/kg)
      if (tauxMontant.length) ctrl(false, '', 'Prime ' + d.premium + ' USD calculée au taux du 1er septembre 2026 (' + tauxMontant[0] + ' FCFA/kg ≈ ' + usdTSept(tauxMontant[0]).toFixed(2) + ' USD/t × ' + fmt(d.volume) + ' kg) mais la phrase du commentaire ne cite pas ce taux (' + (d.commentaire ? 'commentaire : « ' + d.commentaire + ' »' : 'commentaire vide') + ')');
      else ctrl(okOct, 'Prime ' + d.premium + ' USD = ' + PRIME_USD_TONNE + ' USD/t × ' + fmt(d.volume) + ' kg', 'Prime ' + d.premium + ' USD ≠ attendu ' + attendu.toFixed(2) + ' USD (' + PRIME_USD_TONNE + ' USD/t × ' + fmt(d.volume) + ' kg déclarés)');
    }
    ctrl(d.totalID === 0, 'Total ID (USD) = 0', 'Total ID (USD) = ' + d.totalID + ' au lieu de 0');
    // Commentaire de la déclaration : la phrase sur la prime utilisée doit y figurer (espaces, accents et ponctuation ne comptent pas)
    ctrl(cites.length > 0 || NS(d.commentaire).indexOf(NS(PHRASE_PRIME)) >= 0, cites.length ? 'Commentaire : phrase sur la prime au taux du 1er septembre 2026 (' + cites.join(' / ') + ' FCFA/kg) : acceptée' : 'Commentaire : phrase sur la prime utilisée présente', d.commentaire ? 'Commentaire « ' + d.commentaire + ' » : la phrase sur la prime utilisée est absente' : 'Commentaire vide : la phrase sur la prime utilisée est absente (« ' + PHRASE_PRIME + ' »)');
    // Pièces jointes : liasse = connaissement + ticket de pesée
    const pj = d.pieces || [];
    // Décision de Nabi (13/12) : ce qui compte, c'est qu'un document soit déposé. Le nom du fichier peut être différent de celui d'ORIGEN (« B16.pdf », « C1.pdf »…) : il n'est plus exigé.
    if (!pj.length) E.push('Aucune pièce jointe : la coopérative doit déposer au moins la liasse (ticket de pesée, idéalement + connaissement)');
    else {
      const aPes = pj.some((n) => /pes|ticket|bulletin|reception/i.test(n)), aCon = pj.some((n) => /connaiss/i.test(n));
      OK.push(pj.length + ' pièce' + (pj.length > 1 ? 's' : '') + ' jointe' + (pj.length > 1 ? 's' : '') + ' : ' + pj.join(' + ') + (aPes ? (aCon ? ' (ticket + connaissement reconnus)' : ' (ticket de pesée reconnu)') : ' (noms libres, acceptés : l\u2019important est que le document soit déposé)'));
    }
    if (d.redevance !== null) OK.push('Redevance de participation : ' + d.redevance + ' USD (calculée par RACP)');
    return { E, X, OK, primeSept: primeSeptOk };
  }

  // Page « Confirmer la transaction » : on ne clique que si elle correspond exactement à la ligne ordonnée (connaissement, volume, prime, acheteur).
  // vals : valeurs de tous les champs de la page ; job : { conn, volume (kg), prime (USD) }
  function verifierConfirmation(vals, job, titre) {
    const R = []; const has = (f) => (vals || []).some(f); const nombre = (v) => /^[\d\s.,]+$/.test(v);
    if (!/CONFIRMER LA TRANSACTION/.test(N(titre))) R.push('titre de page inattendu');
    if (!has((v) => String(v).toUpperCase() === String(job.conn).toUpperCase())) R.push('connaissement ' + job.conn + ' absent');
    if (!has((v) => nombre(v) && num(v) === job.volume)) R.push('volume ' + job.volume + ' kg absent');
    if (!has((v) => nombre(v) && Math.abs(num(v) - job.prime) < 0.006)) R.push('prime ' + job.prime + ' USD absente');
    if (!has((v) => N(v).indexOf('ECORIGINE') === 0)) R.push('acheteur ECORIGINE absent');
    return { ok: !R.length, raisons: R };
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = { evaluer, manquants, controleDetail, verifierConfirmation, memeCoop, chargerAlias }; }
  if (typeof document === 'undefined') return;

  // ---------- LECTURE DE LA PAGE (OutSystems : tableau « wtTableTransactions ») ----------
  function tableau() { return document.querySelector('table[id$="wtTableTransactions"]'); }
  function lireLignes() {
    const t = tableau(); if (!t) return [];
    const out = [];
    [...t.rows].forEach((r) => {
      if (r.cells.length < 13) return;   // v0.5.1 : plus de saut par index (la 1re ligne de données, la plus récente, était ignorée) ; l'en-tête est écarté par le test sur l'ID numérique
      const c = r.cells; const txt = (x) => x.textContent.trim().replace(/\s+/g, ' ');
      const div = (x) => { const d = x.querySelector('div'); return d ? d.textContent.trim() : ''; };
      const nomSans = (x) => { const d = div(x); return txt(x).replace(d, '').trim(); };
      const id = txt(c[1]); if (!/^\d+$/.test(id)) return;
      out.push({ tr: r, confHref: hrefConfirmerRow(r), href: (c[1].querySelector('a') || {}).href || '', id, activite: txt(c[2]), statut: txt(c[3]), de: nomSans(c[4]), refVendeur: div(c[4]), vers: nomSans(c[5]), refAcheteur: div(c[5]), rapportePar: txt(c[6]), sousProduit: txt(c[8]), volume: num(txt(c[10])), date: txt(c[12]) });
    });
    return out;
  }

  // ---------- LECTURE DE TOUTES LES PAGES DE LA LISTE (v0.4.9) ----------
  // Constat du 02/12 : Elijah ne lisait que la 1re page de RACP (16 lignes) et ratait des déclarations (ex. CTW-34). Il règle maintenant « 100 lignes par page »,
  // compare le nombre de lignes lues au total annoncé par RACP (« N enregistrements ») et tourne les pages ; s'il ne peut pas tout lire, il le dit à ORIGEN.
  const VIDE = (x) => String(x || '').replace(/[\s ]+/g, ' ').trim();
  function totalAnnonce() {
    const feuilles = [...document.querySelectorAll('span,div,td,p,label')].filter((e) => !e.children.length);
    for (const e of feuilles) { const m = /^(\d[\d\s ]*)\s+(?:enregistrements?|records?)$/i.exec(VIDE(e.textContent)); if (m) return parseInt(m[1].replace(/\D/g, ''), 10); }
    return null;
  }
  function selectTaille() {
    return [...document.querySelectorAll('select')].find((x) => [...x.options].some((o) => /^\s*100\s*$/.test(o.text) || o.value === '100')) || null;
  }
  function premierId() { const t = tableau(); const l = t ? lireLignes() : []; return l.length ? l[0].id : ''; }
  async function attendreChangement(avantTable, avantId) {
    for (let i = 0; i < 40; i++) { await attendre(400); const t = tableau(); if (t && (t !== avantTable || premierId() !== avantId) && t.rows.length > 1) { await attendre(500); return true; } }
    return false;
  }
  async function reglerTaillePage() {
    const sel = selectTaille(); if (!sel) return false;
    const cible = [...sel.options].find((o) => /^\s*100\s*$/.test(o.text) || o.value === '100'); if (!cible || sel.value === cible.value) return false;
    const avantT = tableau(), avantId = premierId();
    sel.value = cible.value; sel.dispatchEvent(new Event('change', { bubbles: true }));
    return attendreChangement(avantT, avantId);
  }
  function lienPageSuivante() {
    const cands = [...document.querySelectorAll('a,input[type=button],input[type=submit],button')].filter((e) => {
      const t = VIDE((e.textContent || '') + ' ' + (e.value || '') + ' ' + (e.title || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.className || ''));
      return /(^|\s)(suivant|next|›|»|>)(\s|$)|ListNavigation[_-]?Next|NextPage|btnNext/i.test(t) && !/precedent|previous|prev/i.test(t) && !e.disabled && !/disabled/i.test(e.className || '');
    });
    return cands[0] || null;
  }
  // ---------- FILTRE « A CONFIRMER » (v0.5.0, cases à cocher depuis la v0.5.1) ----------
  // Décision de Nabi (02/12) : Elijah ne lit plus les déclarations déjà confirmées. Sur RACP le filtre Statut est une rangée de cases à cocher
  // (Confirmé, A confirmer, Rejeté, Retiré, Annulation demandée, Annulé, Annulation rejetée, Tous). On ne laisse cochée que « A confirmer », puis « Rechercher ».
  const EST_A_CONFIRMER = /^\s*(a|à)\s*confirmer\s*$/i;
  const NOMS_STATUT = /^(confirm[ée]|a confirmer|à confirmer|rejet[ée]|retir[ée]|annulation demand[ée]e|annul[ée]|annulation rejet[ée]e|tous)$/i;
  // v0.5.2 : le libellé d'une case peut être dans un <label for>, un <label> parent, un texte voisin ou un élément voisin : on prend le premier candidat qui est un nom de statut connu.
  function casesStatut() {
    return [...document.querySelectorAll('input[type=checkbox]')].map((el) => {
      const cands = [];
      if (el.id) { const lab = document.querySelector('label[for="' + el.id.replace(/"/g, '') + '"]'); if (lab) cands.push(lab.textContent); }
      const lp = el.closest ? el.closest('label') : null; if (lp) cands.push(lp.textContent);
      if (el.nextSibling) cands.push(el.nextSibling.textContent);
      if (el.nextElementSibling) cands.push(el.nextElementSibling.textContent);
      if (el.parentElement) { cands.push(el.parentElement.textContent); if (el.parentElement.nextElementSibling) cands.push(el.parentElement.nextElementSibling.textContent); }
      if (el.parentElement && el.parentElement.parentElement) cands.push(el.parentElement.parentElement.textContent);
      const bon = cands.map(VIDE).find((t) => NOMS_STATUT.test(t));
      return { el, txt: bon || '' };
    }).filter((c) => c.txt);
  }
  function etatFiltre() {
    const cs = casesStatut(); const cible = cs.find((c) => EST_A_CONFIRMER.test(c.txt));
    if (!cible) return { trouve: false, ok: false };
    const autres = cs.filter((c) => c !== cible && /^(confirm[ée]|rejet[ée]|retir[ée]|annulation demand[ée]e|annul[ée]|annulation rejet[ée]e|tous)$/i.test(c.txt));
    return { trouve: true, cible, autres, ok: cible.el.checked && autres.length >= 5 && autres.every((c) => !c.el.checked) };
  }
  let filtreStatut = false;
  async function reglerFiltre() {
    filtreStatut = false;
    let f = etatFiltre(); if (!f.trouve) return false;
    if (!f.ok) {
      f.autres.forEach((c) => { if (c.el.checked) c.el.click(); });
      f = etatFiltre(); if (f.trouve && !f.cible.el.checked) f.cible.el.click();
      await attendre(400);
      f = etatFiltre(); if (!f.ok) return false;
      await rafraichirListe();
    } else { await rafraichirListe(); }
    f = etatFiltre(); filtreStatut = f.ok;
    return filtreStatut;
  }
  let infoListe = { lues: 0, total: null, pages: 1, complete: true };
  async function lireLignesPages() {
    await reglerTaillePage();
    const total = totalAnnonce(); const tous = []; const vus = {}; let pages = 1;
    const ajouter = () => lireLignes().forEach((l) => { if (!vus[l.id]) { vus[l.id] = true; tous.push(l); } });
    ajouter(); let fin = false;
    while (pages < 25 && (total == null || tous.length < total)) {
      const suiv = lienPageSuivante(); if (!suiv) { fin = true; break; }
      const avantT = tableau(), avantId = premierId(), n0 = tous.length;
      suiv.click(); if (!(await attendreChangement(avantT, avantId))) break;
      pages++; ajouter(); if (tous.length === n0) break;
    }
    infoListe = { lues: tous.length, total, pages, complete: total == null ? fin : tous.length >= total };
    return tous;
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
      commentaire: get(/400 CARACTERES/),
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
  function appeler(action, data, url) {
    return new Promise((resolve, reject) => {
      const token = GM_getValue('token', '');
      if (!token) { reject(new Error('Colle d’abord le code de liaison (ORIGEN › Déclaration › Saisie OBC › 🔑 Code de liaison).')); return; }
      GM_xmlhttpRequest({
        method: 'POST', url: url || API, headers: { 'Content-Type': 'application/json' }, data: JSON.stringify(Object.assign({ token, action }, data || {})),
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
    const ex = document.getElementById('origen-racp');
    if (ex && ex.getAttribute('data-elijah') === '1') return ex;
    if (ex) ex.remove();      // panneau d'un ancien script (v0.3.0 « ORIGEN ↔ RACP ») : Elijah prend la place
    const p = document.createElement('div'); p.id = 'origen-racp'; p.setAttribute('data-elijah', '1');
    p.style.cssText = 'position:fixed;right:12px;bottom:12px;width:420px;max-height:80vh;min-width:320px;overflow:auto;resize:both;z-index:99999;background:#fff;border:2px solid #0E3B36;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.3);font:12px/1.4 Arial,sans-serif;color:#1E2B29;';
    p.innerHTML = '<div style="background:#0E3B36;color:#fff;padding:8px 10px;font-weight:bold;display:flex;justify-content:space-between;align-items:center"><span>Elijah · contrôle des déclarations RACP <small style="font-weight:normal;opacity:.7">v' + VERSION + '</small></span><span id="or-min" style="cursor:pointer;padding:0 6px">–</span></div>'
      + '<div id="or-corps" style="padding:10px">'
      + '<input id="or-token" placeholder="Code de liaison (ORIGEN › Déclaration › Saisie OBC › 🔑) — une seule fois" style="width:100%;box-sizing:border-box;border:1px solid #cfd8d4;border-radius:6px;padding:5px;margin-bottom:6px;font:12px monospace;display:none">'
      + '<div style="display:flex;gap:6px;flex-wrap:wrap"><button id="or-go" style="flex:1;background:#1F6E5C;color:#fff;border:0;border-radius:6px;padding:7px;cursor:pointer;font-weight:bold">Contrôler les lignes affichées (avec détail)</button>'
      + '<button id="or-man" style="background:#fff;border:1px solid #1F6E5C;color:#1F6E5C;border-radius:6px;padding:7px;cursor:pointer">Camions RA manquants</button>'
      + '<button id="or-rap" style="background:#B8720A;color:#fff;border:0;border-radius:6px;padding:7px;cursor:pointer;font-weight:bold">Rapport d\u2019anomalies (Excel)</button>'
      + '<button id="or-copy" style="background:#fff;border:1px solid #999;border-radius:6px;padding:7px;cursor:pointer">Copier</button></div>'
      + '<div style="margin-top:6px;color:#5B6B68;font-size:11px">Contrôle en lecture seule. Elijah ne clique « Confirmer » que sur les lignes que tu as cochées et demandées dans ORIGEN (Déclaration › Déclaration de certification), après un dernier contrôle de chaque ligne. Astuce : filtre le statut « À confirmer » et affiche 100 lignes.</div>'
      + '<div style="margin-top:6px;padding:6px;background:#f3f7f5;border-radius:6px;line-height:1.7">'
      + '<label style="display:block"><input type="checkbox" id="or-tours"> 🔄 Tours automatiques toutes les <select id="or-int"><option value="5">5</option><option value="10">10</option><option value="20">20</option><option value="30">30</option></select> min (lecture, contrôle, envoi à ORIGEN)</label>'
      + '<label style="display:block"><input type="checkbox" id="or-essai"> 🧪 Essai à blanc : vérifier les validations demandées <b>sans cliquer « Confirmer »</b></label>'
      + '<div id="or-etat" style="color:#5B6B68;font-size:11px"></div></div>'
      + '<div id="or-res" style="margin-top:8px"></div></div>';
    document.body.appendChild(p);
    p.querySelector('#or-min').onclick = () => { const c = p.querySelector('#or-corps'); c.style.display = c.style.display === 'none' ? '' : 'none'; };
    p.querySelector('#or-go').onclick = controler; p.querySelector('#or-rap').onclick = rapportAnomalies; p.querySelector('#or-man').onclick = chercherManquants;
    p.querySelector('#or-copy').onclick = () => { try { navigator.clipboard.writeText(dernierRapport); p.querySelector('#or-res').insertAdjacentHTML('afterbegin', '<div style="color:#1F6E5C">Rapport copié.</div>'); } catch (e) { /* ignoré */ } };
    const cT = p.querySelector('#or-tours'), sI = p.querySelector('#or-int'), cE = p.querySelector('#or-essai');
    cT.checked = GM_getValue('tours', 'oui') === 'oui'; sI.value = String(GM_getValue('intervalle', 5)); cE.checked = essaiActif();
    cT.onchange = () => { GM_setValue('tours', cT.checked ? 'oui' : 'non'); majEtat(); };
    sI.onchange = () => { GM_setValue('intervalle', parseInt(sI.value, 10) || 5); majEtat(); };
    cE.onchange = () => {
      if (!cE.checked && !window.confirm('Désactiver l’essai à blanc ?\n\nElijah cliquera réellement « Confirmer » sur RACP pour les lignes que tu demandes dans ORIGEN. Une confirmation RACP est définitive.')) { cE.checked = true; return; }
      GM_setValue('essai', cE.checked ? 'oui' : 'non'); majEtat();
    };
    rendreDeplacable(p);
    const tok = p.querySelector('#or-token'); if (!GM_getValue('token', '')) tok.style.display = '';
    tok.onchange = () => { GM_setValue('token', tok.value.trim()); tok.style.display = 'none'; };
    return p;
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function dire(h) { panneau().querySelector('#or-res').innerHTML = h; }

  let occupe = false;
  async function controler() {
    if (occupe) { return; } occupe = true;
    try { await controlerCorps(); } finally { occupe = false; }
  }
  async function controlerCorps() {
    dire('Réglage du filtre « A confirmer » puis lecture de la liste RACP…');
    try { await reglerFiltre(); } catch (e) { filtreStatut = false; }
    const lignes = await lireLignesPages();
    if (!lignes.length) { dire('<b style="color:#b3261e">Aucune transaction trouvée sur cette page.</b> Ouvre MultiTrace › onglet Transaction, puis lance une recherche.'); return; }
    dire('Lecture de ' + lignes.length + ' ligne(s) et comparaison avec ORIGEN…');
    let r; try { r = await appeler('camions', { connaissements: [...new Set(lignes.map((l) => l.refVendeur).filter((x) => EST_CONNAISSEMENT.test(x)))] }); } catch (e) { dire('<b style="color:#b3261e">' + esc(e.message) + '</b>'); panneau().querySelector('#or-token').style.display = ''; return; }
    // coopératives qui ont déchargé cette campagne selon ORIGEN : seules leurs déclarations sont contrôlées
    let coopsCamp = null; try { const rc = await appeler('coops_campagne', { depuis: '2026-09-01' }); if (rc && rc.noms && rc.noms.length) coopsCamp = rc.noms.map((x) => N(x)).filter(Boolean); } catch (e) { /* liste indisponible : pas de filtre */ }
    // correspondances de noms de coopérative confirmées par Nabi dans ORIGEN (mémoire) : si la lecture échoue, on garde celles du tour précédent
    try { const ra = await appeler('alias', {}, API2); if (ra && ra.alias) chargerAlias(ra.alias); } catch (e) { /* on garde la mémoire du tour précédent */ }
    const ev = evaluer(lignes, r.camions, coopsCamp);
    const parConn = {}; (r.camions || []).forEach((c) => { if (!parConn[c.connaissement]) parConn[c.connaissement] = c; });
    // 2e niveau : détail de chaque ligne « A confirmer » (lecture seule), comparé au guide de déclaration et à ORIGEN
    const aVerifier = lignes.filter((l) => l.statut === 'A confirmer' && ['hors', 'clos'].indexOf(ev.verdicts[l.id].niveau) < 0 && parConn[l.refVendeur]);
    let fait = 0, pannes = 0;
    for (const l of aVerifier) {
      dire('Détail des transactions : ' + (++fait) + ' / ' + aVerifier.length + '…');
      const v = ev.verdicts[l.id];
      try {
        let det = await chargerDetail(l.href);
        for (let t = 0; t < 2 && !(det.activite || det.vendeurRef || det.vendeurNom); t++) { await attendre(1500); det = await chargerDetail(l.href); }
        if (!(det.activite || det.vendeurRef || det.vendeurNom)) { pannes++; v.niveau = 'examiner'; v.illisible = true; v.raisons = ['Fiche RACP illisible (champs vides) : relue au prochain tour, ne pas valider tant qu\u2019elle n\u2019est pas lue']; continue; }
        const res = controleDetail(det, l, parConn[l.refVendeur]);
        v.ok = res.OK; if (res.primeSept !== null && res.primeSept !== undefined) v.primeDeclaree = res.primeSept;
        if (res.E.length) { v.niveau = 'erreur'; const volDetail = res.E.some((e) => /^Volume commercé/.test(e)); v.raisons = res.E.concat(v.raisons.filter((x) => !/^Conforme/.test(x) && !(volDetail && /^(Écart de|Volume :)/.test(x)))); }
        else if (res.X.length || (v.niveau !== 'ok' && v.niveau !== 'arrondi')) { v.niveau = v.niveau === 'erreur' ? 'erreur' : 'examiner'; v.raisons = v.raisons.filter((x) => !/^Conforme/.test(x)).concat(res.X); }
        else v.raisons = ['Conforme au guide et à ORIGEN (' + res.OK.length + ' points) : ' + fmt(parConn[l.refVendeur].net) + ' kg net payé, prime ' + usd(parConn[l.refVendeur].net).toFixed(2) + ' USD' + (v.niveau === 'arrondi' ? ' — écart d\u2019arrondi de 1 kg toléré' : '')];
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
    try { await pousser(dernierControle); } catch (e) { panneau().querySelector('#or-res').insertAdjacentHTML('beforeend', '<div style="color:#b3261e;margin-top:4px">Envoi à ORIGEN impossible : ' + esc(e.message) + '</div>'); }
    const carte = (l, n) => '<div style="border:1.5px solid ' + ({ ok: '#2E7D46', examiner: '#B8720A', erreur: '#B3261E' }[n]) + ';border-radius:6px;background:' + COUL[n] + ';margin:3px 0;padding:4px 6px"><b>' + esc(l.refVendeur) + '</b> · ' + esc(l.refAcheteur) + ' · ' + fmt(l.volume) + ' kg · n° ' + l.id + (l.statut !== 'A confirmer' ? ' <i>(' + esc(l.statut) + ')</i>' : '') + '<br><span style="color:#444">' + esc(ev.verdicts[l.id].raisons.join(' ; ')) + '</span>' + (ev.verdicts[l.id].ok ? '<details><summary style="cursor:pointer;color:#2E7D46">✔ ' + ev.verdicts[l.id].ok.length + ' point(s) conforme(s)</summary><div style="color:#2E5E3E">' + ev.verdicts[l.id].ok.map((x) => '✔ ' + esc(x)).join('<br>') + '</div></details>' : '') + '</div>';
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
    if (/^Commentaire/.test(x)) return 'Commentaire';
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

  // ---------- TOURS, ENVOI À ORIGEN, ORDRES DE VALIDATION ----------
  const attendre = (ms) => new Promise((r) => setTimeout(r, ms));
  const essaiActif = () => GM_getValue('essai', 'oui') !== 'non';   // par défaut : essai à blanc (aucun clic Confirmer)
  let derniereAct = Date.now(), dernierTour = 0, messageRobot = '';
  ['keydown', 'mousedown', 'input'].forEach((e) => document.addEventListener(e, () => { derniereAct = Date.now(); }, true));

  // Envoie à ORIGEN toutes les lignes « A confirmer » / « Confirmé » lues, avec leur verdict
  async function pousser(dc) {
    const lignes = dc.lignes.filter((l) => l.statut === 'A confirmer' || l.statut === 'Confirmé').map((l) => {
      const v = dc.ev.verdicts[l.id];
      return v && ['ok', 'arrondi', 'examiner', 'erreur'].indexOf(v.niveau) >= 0 ? { id: l.id, connaissement: l.refVendeur, cooperative: l.de, acheteur: l.vers, volume: l.volume, prime: (v.primeDeclaree !== undefined ? v.primeDeclaree : usd(l.volume)), statut: l.statut, niveau: v.niveau, raisons: v.raisons } : null;
    }).filter(Boolean).slice(0, 500);
    const n = (x) => lignes.filter((l) => l.niveau === x && l.statut === 'A confirmer').length;
    messageRobot = 'Tour : ' + lignes.length + ' ligne(s), ' + (n('ok') + n('arrondi')) + ' à valider, ' + n('examiner') + ' à examiner, ' + n('erreur') + ' erreur(s)'
      + (infoListe.total != null ? ' · RACP annonce ' + infoListe.total + ' enregistrement(s), ' + infoListe.lues + ' lu(s) sur ' + infoListe.pages + ' page(s)' : ' · total RACP non lisible, ' + infoListe.pages + ' page(s) lue(s)')
      + (infoListe.complete ? '' : ' · LISTE INCOMPLÈTE : ' + (infoListe.total != null ? (infoListe.total - infoListe.lues) + ' ligne(s) non lue(s)' : 'pagination non reconnue'));
    // La liste est « filtrée A confirmer » seulement si le filtre est réglé, que toutes les lignes lues sont bien « A confirmer » et que la liste est lue en entier :
    // ORIGEN peut alors considérer qu'une ligne « A confirmer » absente de la liste n'y est plus (confirmée ou retirée sur RACP).
    const filtreSur = filtreStatut && infoListe.complete && dc.lignes.length > 0 && dc.lignes.every((l) => l.statut === 'A confirmer');
    messageRobot = (filtreSur ? 'Filtre « A confirmer » actif · ' : filtreStatut ? 'Filtre réglé mais liste incomplète ou mélangée · ' : 'Filtre « A confirmer » introuvable (' + document.querySelectorAll('input[type=checkbox]').length + ' case(s) à cocher sur la page, ' + casesStatut().length + ' reconnue(s)) : lecture de tout l’historique · ') + messageRobot;
    await appeler('scan', { lignes, version: VERSION, essai: essaiActif(), message: messageRobot, filtre: filtreSur ? 'A confirmer' : '' }, API2);
    return lignes.length;
  }

  // Relance la recherche de la page (comme si Nabi cliquait « Rechercher ») et attend que le tableau soit rechargé
  async function rafraichirListe() {
    const b = document.querySelector('input[id$="wtbtnSearch"]'); if (!b) return false;
    const avant = tableau(); b.click();
    for (let i = 0; i < 30; i++) { await attendre(400); const t = tableau(); if (t && t !== avant && t.rows.length > 1) { await attendre(600); return true; } }
    return false;
  }
  function hrefConfirmerRow(tr) {
    const b = [...tr.cells[0].querySelectorAll('input')].find((i) => (i.value || '').trim() === 'Confirm');
    const m = b && /href='([^']+)'/.exec(b.getAttribute('onclick') || ''); return m && /ConfirmTrade\.aspx/i.test(m[1]) ? new URL(m[1], location.href).href : '';
  }
  function hrefConfirmer(l) { return l.confHref || hrefConfirmerRow(l.tr); }
  async function resultat(id, etat, message) { try { await appeler('resultat', { id, etat, message }, API2); } catch (e) { /* ORIGEN sera remis à jour au prochain tour */ } }

  // Ouvre la page « Confirmer la transaction » dans un onglet en arrière-plan : cet onglet (même script) la vérifie puis clique « Confirmer ».
  // Ici on attend son compte rendu, puis on relit le statut de la transaction sur RACP.
  function confirmerLigne(l, href, essai, primeDeclaree) {
    return new Promise((resolve) => {
      const job = { id: l.id, conn: l.refVendeur, volume: Math.round(l.volume), prime: (primeDeclaree !== undefined && primeDeclaree !== null ? primeDeclaree : usd(l.volume)), essai, etat: 'a_faire', t0: Date.now(), msg: '' };
      GM_setValue('job', JSON.stringify(job));
      let tab = null; try { tab = GM_openInTab(href, { active: false, insert: true, setParent: true }); } catch (e) { /* ignoré */ }
      const fermer = () => { try { if (tab && tab.close) tab.close(); } catch (e) { /* ignoré */ } };
      const debut = Date.now();
      const iv = setInterval(async () => {
        let j = {}; try { j = JSON.parse(GM_getValue('job', '{}')); } catch (e) { /* ignoré */ }
        const fini = ['refus', 'essai_ok', 'clique'].indexOf(j.etat) >= 0;
        if (!fini && Date.now() - debut < 60000) return;
        clearInterval(iv);
        if (!fini) { fermer(); GM_setValue('job', '{}'); resolve({ etat: 'echec', message: 'La page de confirmation ne s’est pas ouverte ou n’a pas répondu en 60 s. Rien n’a été cliqué.' }); return; }
        if (j.etat === 'refus') { fermer(); GM_setValue('job', '{}'); resolve({ etat: 'echec', message: j.msg || 'Page de confirmation refusée.' }); return; }
        if (j.etat === 'essai_ok') { fermer(); GM_setValue('job', '{}'); resolve({ etat: 'essai', message: j.msg }); return; }
        let ok = false, st = '';
        for (let i = 0; i < 14 && !ok; i++) { await attendre(3000); try { st = (await chargerDetail(l.href)).statut || ''; const nn = N(st); ok = /CONFIRM/.test(nn) && !/^A /.test(nn); } catch (e) { /* on réessaie */ } }
        fermer(); GM_setValue('job', '{}');
        resolve(ok ? { etat: 'fait', message: 'Confirmée sur RACP (statut lu : ' + st + ')' } : { etat: 'echec', stop: true, message: 'Clic « Confirmer » effectué mais le statut RACP n’a pas changé (statut lu : ' + (st || '?') + ') — à vérifier sur RACP.' });
      }, 500);
    });
  }

  // Exécute les validations demandées dans ORIGEN : ré-contrôle chaque ligne (verdict du tour qui vient d’avoir lieu), puis confirme
  async function executer() {
    if (!dernierControle) return;
    let r; try { r = await appeler('ordres', {}, API2); } catch (e) { return; }
    const ordres = (r.ordres || []).slice(0, 25); if (!ordres.length) return;
    const essai = essaiActif(); let faits = 0, attente = 0;
    for (const o of ordres) {
      const l = dernierControle.lignes.find((x) => x.id === String(o.transaction_id));
      if (!l) { attente++; continue; }   // ligne pas affichée dans la liste actuelle : l’ordre reste en attente
      const v = dernierControle.ev.verdicts[l.id];
      if (l.refVendeur !== o.connaissement || Math.round(l.volume) !== Math.round(Number(o.volume_kg))) {
        await resultat(l.id, 'echec', 'La ligne ne correspond plus à l’ordre (connaissement ou volume modifié sur RACP) — rien cliqué'); continue;
      }
      if (l.statut !== 'A confirmer' || !v || ['ok', 'arrondi'].indexOf(v.niveau) < 0) {
        await resultat(l.id, 'echec', 'Refusée au dernier contrôle : ' + (v ? LIB[v.niveau] + ' — ' + v.raisons.join(' ; ') : 'ligne modifiée') + ' (rien cliqué)'); continue;
      }
      const href = hrefConfirmer(l);
      if (!href) { await resultat(l.id, 'echec', 'Bouton « Confirm » introuvable sur la ligne (rien cliqué)'); continue; }
      dire('<b>' + (essai ? '🧪 Essai à blanc' : 'Validation') + ' : ' + esc(l.refVendeur) + '…</b>');
      await resultat(l.id, 'en_cours', essai ? 'Essai à blanc en cours…' : 'Validation en cours…');
      const res = await confirmerLigne(l, href, essai, v.primeDeclaree);
      await resultat(l.id, res.etat, res.message); faits++;
      if (res.stop) break;   // un doute : on arrête tout, rien d’autre n’est cliqué
      await attendre(1500);
    }
    messageRobot = (essai ? 'Essai à blanc : ' : 'Validations : ') + faits + ' ordre(s) traité(s)' + (attente ? ', ' + attente + ' en attente (ligne non affichée)' : '');
    if (faits) { await rafraichirListe(); await controler(); }
  }

  async function tour(premier) {
    if (occupe) return; dernierTour = Date.now();
    try {
      if (!premier) await rafraichirListe();
      await controler();
      await executer();
    } catch (e) { dire('<b style="color:#b3261e">Tour interrompu : ' + esc(e.message) + '</b>'); }
    majEtat();
  }
  function majEtat() {
    const e = document.getElementById('or-etat'); if (!e) return;
    const on = GM_getValue('tours', 'oui') === 'oui', m = parseInt(GM_getValue('intervalle', 5), 10) || 5;
    const reste = Math.max(0, Math.round((dernierTour + m * 60000 - Date.now()) / 60000));
    e.textContent = (on ? 'Prochain tour dans ~' + reste + ' min. ' : 'Tours automatiques arrêtés. ') + (essaiActif() ? 'Mode essai : aucun clic « Confirmer ».' : 'MODE RÉEL : les validations demandées sont cliquées.') + (messageRobot ? ' · ' + messageRobot : '') + texteSession();
  }
  setInterval(() => {
    try {
      const p = document.getElementById('origen-racp'); if (!p || occupe || !GM_getValue('token', '')) return;
      majEtat();
      if (GM_getValue('tours', 'oui') !== 'oui') return;
      const m = parseInt(GM_getValue('intervalle', 5), 10) || 5;
      if (Date.now() - dernierTour < m * 60000) return;
      if (Date.now() - derniereAct < 30000) return;     // tu es en train d’utiliser la page : on ne la rafraîchit pas sous tes doigts
      if (document.activeElement && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName) && document.activeElement.closest('#origen-racp') === null && Date.now() - derniereAct < 120000) return;
      tour(dernierTour === 0);
    } catch (e) { /* ignoré */ }
  }, 5000);

  // ---------- ONGLET « CONFIRMER LA TRANSACTION » (ouvert par Elijah, jamais par hasard) ----------
  function banniere(t, couleur) {
    const b = document.createElement('div'); b.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;padding:8px 12px;color:#fff;font:13px Arial;background:' + (couleur || '#0E3B36'); b.textContent = 'Elijah : ' + t; document.body.appendChild(b);
  }
  function pageConfirmation() {
    if (!/\/ConfirmTrade\.aspx/i.test(location.pathname)) return false;
    let job = {}; try { job = JSON.parse(GM_getValue('job', '{}')); } catch (e) { /* ignoré */ }
    if (job.etat !== 'a_faire' || !job.t0 || Date.now() - job.t0 > 120000) { banniere('aucun ordre en cours pour cette page — Elijah ne fait rien ici.', '#555'); return true; }
    const sauver = (etat, msg) => { job.etat = etat; job.msg = msg; GM_setValue('job', JSON.stringify(job)); };
    const vals = [...document.querySelectorAll('input,textarea')].filter((e) => ['hidden', 'submit', 'button', 'checkbox', 'radio'].indexOf(e.type) < 0).map((e) => String(e.value || '').trim());
    const v = verifierConfirmation(vals, job, document.title);
    if (!v.ok) { sauver('refus', 'La page de confirmation ne correspond pas à la ligne attendue : ' + v.raisons.join(' ; ') + ' (rien cliqué)'); banniere('page différente de la ligne ordonnée, rien cliqué.', '#B3261E'); return true; }
    if (job.essai) { sauver('essai_ok', 'Essai à blanc : la page de confirmation correspond (connaissement ' + job.conn + ', ' + job.volume + ' kg, prime ' + job.prime + ' USD, acheteur ECORIGINE). « Confirmer » n’a pas été cliqué.'); banniere('essai à blanc réussi, « Confirmer » non cliqué.'); return true; }
    const btn = [...document.querySelectorAll('input[type=submit]')].find((b) => (b.value || '').trim() === 'Confirmer');
    if (!btn) { sauver('refus', 'Bouton « Confirmer » introuvable sur la page (rien cliqué)'); banniere('bouton « Confirmer » introuvable.', '#B3261E'); return true; }
    sauver('clique', ''); banniere('confirmation de ' + job.conn + ' en cours…');
    const w = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window; const ancien = w.confirm;
    w.confirm = () => true;      // la boîte « Êtes-vous sûr ? » de RACP : la demande a déjà été confirmée par Nabi dans ORIGEN
    btn.click();
    setTimeout(() => { try { w.confirm = ancien; } catch (e) { /* ignoré */ } }, 5000);
    return true;
  }
  if (pageConfirmation()) return;

  // ---------- SESSION RACP : maintien toutes les 4 minutes + détection de déconnexion (0.5.7) ----------
  // Toutes les 4 minutes, Elijah redemande la page courante à RACP avec ta session (comme un clic) : si la session expire à l'inactivité, elle est renouvelée.
  // Si RACP renvoie la page de connexion, Elijah le note (heure, durée de la session tenue), te prévient par une notification et un bandeau, et ORIGEN affiche l'heure de son dernier passage.
  // Il ne se reconnecte jamais tout seul : la connexion reste la tienne.
  const PING_MS = 4 * 60000;
  const hm = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const duree = (ms) => { const m = Math.round(ms / 60000); return m < 90 ? m + ' min' : (m / 60).toFixed(1).replace('.', ',') + ' h'; };
  function ecranConnexion(html, url) {
    return /(\/login|signin|sign-in|b2clogin|\/authorize|\/oauth2?)/i.test(String(url || '')) || /<input[^>]+type=["']?password/i.test(String(html || ''));
  }
  function lirePing() { try { return JSON.parse(GM_getValue('ping', '{}')); } catch (e) { return {}; } }
  function texteSession() {
    const p = lirePing(); if (!p.t) return '';
    if (p.etat === 'deconnecte') return ' · ⚠ RACP t\u2019a déconnecté vers ' + hm(p.t) + (p.tenue ? ' (session tenue ' + duree(p.tenue) + ')' : '') + ' : reconnecte-toi.';
    if (p.etat === 'erreur') return ' · maintien de session : réponse illisible à ' + hm(p.t) + '.';
    return ' · session RACP maintenue (' + hm(p.t) + ').';
  }
  async function maintienSession() {
    const avant = lirePing(), debut = avant.debut || Date.now();
    let r = { t: Date.now(), etat: 'ok', debut };
    try {
      const rep = await fetch(location.pathname + location.search, { credentials: 'include', cache: 'no-store' });
      const html = await rep.text();
      if (!rep.ok || ecranConnexion(html, rep.url)) {
        r = { t: Date.now(), etat: 'deconnecte', http: rep.status, debut: 0, tenue: avant.etat === 'ok' ? Date.now() - debut : (avant.tenue || 0) };
        if (avant.etat !== 'deconnecte') {
          try { GM_notification({ title: 'Elijah — RACP déconnecté', text: 'RACP t\u2019a déconnecté (' + hm(Date.now()) + '). Reconnecte-toi pour qu\u2019Elijah reprenne ses tours.', timeout: 0 }); } catch (e) { /* notification refusée */ }
          banniere('RACP t\u2019a déconnecté à ' + hm(Date.now()) + ' : reconnecte-toi pour qu\u2019Elijah reprenne.', '#B3261E');
        }
      } else if (avant.etat === 'deconnecte') { r.debut = Date.now(); }
    } catch (e) { r = { t: Date.now(), etat: 'erreur', msg: String(e && e.message || e), debut }; }
    GM_setValue('ping', JSON.stringify(r)); try { majEtat(); } catch (e) { /* panneau pas encore là */ }
  }
  setInterval(() => { maintienSession(); }, PING_MS);
  setTimeout(() => { maintienSession(); }, 20000);

  // le panneau s'affiche dès que la liste des transactions est présente (la page est reconstruite par OutSystems)
  let vu = false;
  setInterval(() => { try { if (tableau() && (!document.getElementById('origen-racp') || document.getElementById('origen-racp').getAttribute('data-elijah') !== '1')) { panneau(); vu = true; } else if (!tableau() && vu) { const p = document.getElementById('origen-racp'); if (p) p.remove(); vu = false; } } catch (e) { /* ignoré */ } }, 1500);
})();
