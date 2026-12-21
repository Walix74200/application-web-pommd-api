'use strict';
const vue = document.getElementById('vue');
const local = d => d.toLocaleDateString('sv-SE'); // AAAA-MM-JJ à l'heure locale
const kg = n => n.toLocaleString('fr-FR', { maximumFractionDigits: 2 });
const esc = t => String(t).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');

// ---------- Jours ----------
const JOURS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const aujourdhui = () => local(new Date());
const midi = j => new Date(j + 'T12:00');
const decaler = (j, n) => { const d = midi(j); d.setDate(d.getDate() + n); return local(d); };
const rang = j => (midi(j).getDay() + 6) % 7; // 0 = lundi
const ouvre = j => rang(j) > 4 ? decaler(j, 7 - rang(j)) : j; // le week-end renvoie au lundi suivant
const enDate = (j, options) => midi(j).toLocaleDateString('fr-FR', options);
const courte = j => enDate(j, { weekday: 'short', day: 'numeric', month: 'short' });

let jour = sessionStorage.getItem('jour') || ouvre(aujourdhui()); // jour de livraison affiché
let donnees = null;            // la semaine affichée
let confirmees = null;         // la dernière version reçue du serveur (JSON)
let catalogue = { magasins: [], produits: [] };
let version = 0;               // change à chaque modification : ignore les lectures périmées
let enCours = 0;
let file = Promise.resolve();  // les envois partent dans l'ordre des gestes
let saisie = null;             // formulaire ouvert
let rendu = '';                // moment() du dernier affichage : la liste change avec le jour et l'heure des rappels
let glisse = false;            // une commande est en train d'être glissée vers un camion

// ---------- Échanges avec le serveur ----------
async function api(url, methode = 'GET', corps) {
  let r;
  const arret = new AbortController();
  const limite = setTimeout(() => arret.abort(), 15000);
  try {
    r = await fetch(url, {
      method: methode, cache: 'no-store', signal: arret.signal,
      headers: corps ? { 'Content-Type': 'application/json' } : {},
      body: corps && JSON.stringify(corps),
    });
  } catch {
    document.getElementById('hors-ligne').hidden = false;
    throw new Error('Pas de connexion : la modification n’a pas été enregistrée.');
  } finally { clearTimeout(limite); }
  document.getElementById('hors-ligne').hidden = true;
  if (r.status === 401) { location.href = '/connexion'; throw new Error('Reconnectez-vous.'); }
  const data = await r.json().catch(() => ({ erreur: 'Le serveur ne répond pas correctement.' }));
  if (!r.ok) throw Object.assign(new Error(data.erreur), data);
  return data;
}

function recevoir(d) {
  donnees = d;
  confirmees = JSON.stringify(d);
}

// Envoie une modification. Le serveur renvoie la semaine affichée, à jour.
function modifier(url, methode, corps) {
  version++; enCours++;
  const envoi = file.then(() => api(`${url}?jour=${jour}`, methode, corps));
  file = envoi.catch(() => {});
  return envoi.then(d => {
    if (!d.jours[jour]) return; // on a changé de semaine entre-temps
    if (enCours === 1) recevoir(d); else confirmees = JSON.stringify(d);
  }).finally(() => { enCours--; version++; });
}

async function actualiser() {
  const v = version, j = jour;
  const d = await api('/api/livraisons/' + j);
  if (v !== version || enCours || j !== jour) return;
  const change = JSON.stringify(d) !== confirmees;
  recevoir(d);
  if ((change || rendu !== moment()) && !saisie && !glisse) afficher();
}

let minuterie;
function dire(texte, erreur) {
  const m = document.getElementById('message');
  m.textContent = texte; m.className = 'message' + (erreur ? ' erreur' : ''); m.hidden = false;
  clearTimeout(minuterie);
  minuterie = setTimeout(() => { m.hidden = true; }, erreur ? 6000 : 3000);
}

// ---------- Calculs ----------
const camions = () => donnees.jours[jour];
const camion = (n, date = jour) => donnees.jours[date][n - 1];
const nomCamion = c => c.nom || 'Camion ' + c.numero;
const complet = o => o.lignes.every(l => l.charge);
const somme = (lignes, enKg) => lignes.reduce((s, l) => s + ((l.unite === 'kg') === enKg ? l.quantite : 0), 0);
const poids = lignes => somme(lignes, true);
const total = lignes => {
  const p = somme(lignes, false);
  return kg(poids(lignes)) + ' kg' + (p ? ' + ' + kg(p) + ' pièces' : '');
};
const toutes = c => c.commandes.flatMap(o => o.lignes);
const pluriel = (n, mot) => n + ' ' + mot + (n > 1 ? 's' : '');
const dateLongue = () => enDate(jour, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

// Le poids d'une caisse dépend du fruit. On parle en caisses pour la saisie et le chargement, en kilos ailleurs.
function enCaisses(lignes) {
  let caisses = 0, reste = 0, pieces = 0;
  for (const l of lignes) {
    if (l.unite !== 'kg') { pieces += l.quantite; continue; }
    const g = Math.round(l.quantite * 1000), caisse = l.kg_caisse * 1000;
    caisses += Math.floor(g / caisse);
    reste += g % caisse;
  }
  return [caisses && pluriel(caisses, 'caisse'), reste && kg(reste / 1000) + ' kg', pieces && kg(pieces) + ' pièces'].filter(Boolean).join(' + ');
}

// Les pommes partent parfois en grandes caisses : on le signale partout où la variété est écrite.
const GRANDE = 14;
const nomLigne = l => esc(l.produit) + (l.kg_caisse === GRANDE ? ` <span class="grande">caisses de ${GRANDE} kg</span>` : '');

// Hauteur des piles pour répartir le poids sur tout le camion : poids ÷ 5 kg ÷ 46 piles, arrondi au-dessus.
const hauteur = c => Math.ceil(Math.round(poids(toutes(c)) * 100) / 100 / 5 / 46);

function etat(c) {
  const l = toutes(c), faites = l.filter(x => x.charge).length;
  return `
    <div class="barre"><i style="width:${l.length ? faites / l.length * 100 : 0}%"></i></div>
    <div class="tete"><span>${charge(c) ? '<b>Tout est chargé</b>' : `${faites} / ${l.length} produits chargés`}</span>
      ${poidsCamion(c)}</div>${depassement(c)}`;
}

// ---------- Limite de poids (facultative, n'empêche jamais d'ajouter) ----------
const exces = (c, plus = 0) => c.limite ? poids(toutes(c)) + plus - c.limite : 0;
const poidsCamion = c => `<b class="nb ${exces(c) > 0 ? 'alerte' : ''}">${total(toutes(c))}${c.limite ? ` / limite ${kg(c.limite)} kg` : ''}</b>`;
const depassement = c => exces(c) > 0 ? `<p class="depasse">Limite dépassée de ${kg(exces(c))} kg</p>` : '';

// ---------- Écrans ----------
const PAGES = { magasins: 'Magasins', '': 'Commandes', repartition: 'Répartition', totaux: 'À préparer', chargement: 'Chargement' };

const enAttente = () => donnees.a_repartir.map(o => ({ o, c: null, date: '' }));
const dansCamions = date => donnees.jours[date].flatMap(c => c.commandes.map(o => ({ o, c, date })));
// Toutes les commandes à répartir, plus celles des camions de la semaine affichée.
const commandes = () => [...enAttente(), ...Object.keys(donnees.jours).flatMap(dansCamions)];
// Lundi à vendredi, et le week-end seulement s'il contient des livraisons.
const joursAffiches = () => Object.keys(donnees.jours).filter((j, i) => i < 5 || dansCamions(j).length);
const trouver = id => commandes().find(x => x.o.id === id);
const parNom = (a, b) => a.o.magasin.localeCompare(b.o.magasin, 'fr') || a.o.jour.localeCompare(b.o.jour);
const charge = c => c.commandes.length > 0 && c.commandes.every(complet);
const fini = c => c.commandes.length > 0 && c.commandes.every(o => o.termine);
const memeNom = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const couleur = c => `c${(c.numero - 1) % 8 + 1}`; // chaque camion garde sa couleur partout
const badge = (c, date) => c ? `<span class="badge ${couleur(c)}">${courte(date)} · ${esc(nomCamion(c))}</span>` : '<span class="badge c0">À répartir</span>';

// Menu des camions, pour tous les jours de la semaine.
const menuCamions = (o, c, date) => `
  <select data-deplacer="${o.id}" aria-label="Camion de ${esc(o.magasin)}"><option value="|0" ${c ? '' : 'selected'}>${c ? 'Enlever du camion' : 'À répartir'}</option>
    ${joursAffiches().map(j => `<optgroup label="${JOURS[rang(j)]}">${donnees.jours[j].map(x =>
      `<option value="${j}|${x.numero}" ${x === c ? 'selected' : ''}>${j === date || !c ? '' : JOURS[rang(j)] + ' · '}${esc(nomCamion(x))}</option>`).join('')}</optgroup>`).join('')}</select>`;

function cadre(page, contenu) {
  const reste = donnees.a_repartir.length;
  return `
    <div class="entete"><h1>Livraisons</h1><a class="btn" href="/circuit">Circuit</a><a class="btn" href="#/export">Télécharger Excel</a><a class="btn" href="/">Accueil</a><a class="btn" href="/deconnexion">Déconnexion</a></div>
    <nav class="onglets">${Object.entries(PAGES).map(([p, t]) =>
      `<a href="#/${p}" ${p === page ? 'aria-current="page"' : ''}>${t}${p === 'repartition' && reste ? ` <span class="pastille">${reste}</span>` : ''}</a>`).join('')}</nav>
    ${page === 'magasins' ? '' : choixSemaine(page === 'repartition' || page === 'chargement', page === 'repartition')}
    ${contenu}`;
}

function choixSemaine(avecJours, avecCarte) {
  const j = Object.keys(donnees.jours), actuel = ouvre(aujourdhui()), recul = Math.max(0, rang(jour) - 4);
  const retour = avecJours ? jour !== actuel : !donnees.jours[actuel];
  return `
    <div class="semaine">
      <div class="ligne"><button class="btn carre" data-jour="${decaler(jour, -7 - recul)}" aria-label="Semaine précédente">‹</button>
        <strong>Semaine du ${enDate(j[0], j[0].slice(0, 7) === j[4].slice(0, 7) ? { day: 'numeric' } : { day: 'numeric', month: 'long' })} au ${enDate(j[4], { day: 'numeric', month: 'long' })}</strong>
        <button class="btn carre" data-jour="${decaler(jour, 7 - recul)}" aria-label="Semaine suivante">›</button>
        ${retour ? `<button class="btn" data-jour="${actuel}">${avecJours ? 'Aujourd’hui' : 'Cette semaine'}</button>` : ''}
        ${avecCarte ? `<button class="btn vue-carte" id="vue-carte" aria-expanded="${carteOuverte}">${carteOuverte ? 'Masquer la carte' : 'Vue carte'}</button>` : ''}</div>
      ${avecJours ? `<div class="jours">${joursAffiches().map(x => `
        <button class="btn" data-jour="${x}" aria-pressed="${x === jour}"><b>${JOURS[rang(x)]}</b><small>${enDate(x, { day: 'numeric', month: 'short' })}</small></button>`).join('')}</div>` : ''}
    </div>`;
}

const detailles = new Set(); // commandes dont le détail est ouvert
const detail = o => `<div class="detail"><div class="doux">Commande du ${courte(o.jour)}</div>
  <div class="ligne">${o.lignes.map(l => `<span class="article">${nomLigne(l)} <b class="nb">${kg(l.quantite)} ${l.unite}</b></span>`).join('')}</div></div>`;
const aucune = '<div class="carte vide"><p>Aucune commande à répartir ni à livrer cette semaine.</p><a class="btn principal" href="#/saisie">Nouvelle commande</a></div>';
const note = t => t ? `<div class="note">${esc(t)}</div>` : '';

// ---------- Carnet des magasins ----------
let filtre = '';
let parJour = true; // true : les magasins à appeler aujourd'hui d'abord ; false : par nom
let jourVu = ''; // '' : tous ; '1' à '5' : un jour d'appel ; '0' : sans jour

// Chaque jour d'appel a sa couleur : lundi bleu, mardi vert, mercredi jaune, jeudi orange, vendredi rouge.
const LETTRES = ['L', 'M', 'M', 'J', 'V'];
// Le samedi et le dimanche, on prépare déjà le lundi.
const jourAppel = () => String(Math.min(rang(aujourdhui()), 5) % 5 + 1);
// 0 pour le jour d'appel d'aujourd'hui, 1 pour le suivant… 9 pour un magasin sans jour.
const ecart = (m, j = jourAppel()) => m.jours_appel ? Math.min(...[...m.jours_appel].map(x => (x - j + 5) % 5)) : 9;
const prochainJour = m => m.jours_appel ? String((ecart(m) + +jourAppel() - 1) % 5 + 1) : '';
const appeleAujourdhui = m => (m.dernier_appel || '').startsWith(aujourdhui());
const visible = m => `${m.nom} ${m.interlocuteur}`.toLowerCase().includes(filtre.toLowerCase())
  && (!jourVu || (jourVu === '0' ? !m.jours_appel : m.jours_appel.includes(jourVu)));
const tel = m => m.telephone ? `<a class="nb" href="tel:${esc(m.telephone.replace(/[^+\d]/g, ''))}">${esc(m.telephone)}</a>` : '';
const quand = m => enDate(m.dernier_appel.slice(0, 10), { weekday: 'long', day: 'numeric', month: 'long' }) + (m.dernier_appel[10] ? ' à ' + m.dernier_appel.slice(11).replace(':', ' h ') : '');
const dateAppel = m => !m.dernier_appel ? '<span class="doux">–</span>'
  : appeleAujourdhui(m) ? `<b>Aujourd’hui</b>${m.dernier_appel[10] ? `<small>${m.dernier_appel.slice(11).replace(':', ' h ')}</small>` : ''}`
  : enDate(m.dernier_appel.slice(0, 10), { day: '2-digit', month: '2-digit', year: 'numeric' });
// Les cinq pastilles L M M J V : un appui ajoute ou retire le jour.
const pastillesJours = m => `<div class="jours-appel">${LETTRES.map((l, i) => `<button class="jp j${i + 1}" data-jour-appel="${i + 1}" data-magasin="${m.id}"
  aria-pressed="${m.jours_appel.includes(String(i + 1))}" aria-label="${JOURS[i]}" title="${JOURS[i]}">${l}</button>`).join('')}</div>`;

function vueMagasins() {
  const liste = [...donnees.magasins], aujourd = jourAppel(), semaine = rang(aujourdhui()) < 5;
  const prises = new Map();
  for (const { o } of commandes()) if (!o.termine) {
    const cle = o.magasin.trim().toLowerCase();
    prises.set(cle, [...(prises.get(cle) || []), ...o.lignes]);
  }
  // Groupes : aujourd'hui, puis les jours suivants dans l'ordre, puis les magasins sans jour.
  const groupes = new Map();
  if (parJour) {
    liste.sort((a, b) => ecart(a) - ecart(b) || a.nom.localeCompare(b.nom, 'fr'));
    for (const m of liste) {
      const e = ecart(m), j = prochainJour(m);
      const titre = e === 9 ? 'Sans jour d’appel' : e === 0 && semaine ? `À appeler aujourd’hui · ${JOURS[j - 1]}` : `À appeler ${JOURS[j - 1].toLowerCase()}`;
      if (!groupes.has(e)) groupes.set(e, { titre, j, magasins: [] });
      groupes.get(e).magasins.push(m);
    }
  } else groupes.set(0, { titre: '', j: '', magasins: liste });
  const aAppeler = liste.filter(m => m.jours_appel.includes(aujourd)), faits = aAppeler.filter(appeleAujourdhui);
  const ligne = m => {
    const lignes = prises.get(m.nom.toLowerCase()), j = prochainJour(m), fait = semaine && m.jours_appel.includes(aujourd) && appeleAujourdhui(m);
    return `
        <tr data-id="${m.id}" class="${j ? 'j' + j : 'j0'}${fait ? ' appele' : ''}" ${visible(m) ? '' : 'hidden'}>
          <th scope="row"><a href="#/appel/${m.id}">${esc(m.nom)}</a>${fait ? '<small class="ok">✓ appelé aujourd’hui</small>' : ''}${m.rappel ? `<small class="a-rappeler ${enRetard(m) ? 'retard' : ''}">À rappeler ${quandRappel(m)}</small>` : ''}${signalements(m.nom).length ? `<small class="a-signaler">Note de livreur : ${signalements(m.nom).map(s => esc(s.texte)).join(' · ')}</small>` : ''}</th>
          <td>${pastillesJours(m)}</td>
          <td>${esc(m.interlocuteur)}</td>
          <td>${tel(m)}</td>
          <td class="quand">${dateAppel(m)}</td>
          <td class="nb">${lignes ? enCaisses(lignes) || '0 caisse' : '<span class="doux">–</span>'}</td>
          <td class="texte">${esc(m.note)}</td>
          <td class="actions"><button class="btn" data-appele="${m.id}" aria-label="${esc(m.nom)} appelé maintenant">Appelé</button><button class="btn" data-rappeler="${m.id}" aria-label="${esc(m.nom)} n’a pas répondu, à rappeler">Pas répondu</button><a class="btn" href="#/magasin/${m.id}">Modifier</a></td>
        </tr>`;
  };
  return `
    <div class="entete">
      ${liste.length ? `<input id="filtre" value="${esc(filtre)}" placeholder="Rechercher un magasin" aria-label="Rechercher un magasin" style="flex:1 1 220px;width:auto">` : '<span style="flex:1"></span>'}
      <a class="btn principal" href="#/magasin">Ajouter un magasin</a></div>
    ${liste.length ? `
    ${semaine ? `<p class="bilan-appels j${aujourd}"><b>${JOURS[aujourd - 1]} :</b> ${aAppeler.length
      ? `${faits.length} appelé${faits.length > 1 ? 's' : ''} sur ${pluriel(aAppeler.length, 'magasin')} à appeler aujourd’hui`
      : 'aucun magasin n’a ce jour d’appel pour l’instant'}</p>` : ''}
    ${listeSignalements()}
    ${listeRappels()}
    <div class="ligne filtres-jours">
      <span class="ligne" role="group" aria-label="Ordre de la liste"><button class="btn" data-tri="jour" aria-pressed="${parJour}">Par jour d’appel</button><button class="btn" data-tri="nom" aria-pressed="${!parJour}">Par nom</button></span>
      <span class="ligne" role="group" aria-label="Afficher">
        <button class="puce" data-voir-jour="" aria-pressed="${!jourVu}">Tous</button>
        ${JOURS.slice(0, 5).map((x, i) => `<button class="puce jour j${i + 1}" data-voir-jour="${i + 1}" aria-pressed="${jourVu === String(i + 1)}">${x}</button>`).join('')}
        <button class="puce" data-voir-jour="0" aria-pressed="${jourVu === '0'}">Sans jour</button></span></div>
    ${legendeSecteurs()}
    <div class="tableau"><table class="carnet">
      <thead><tr><th>Magasin</th><th>Jours d’appel</th><th>Interlocuteur</th><th>Téléphone</th><th>Dernier appel</th><th>Commande en cours</th><th>Note</th><th><span class="cache">Actions</span></th></tr></thead>
      ${[...groupes.values()].map(g => `<tbody>${g.titre ? `<tr class="titre-groupe j${g.j || 0}" ${g.magasins.some(visible) ? '' : 'hidden'}><th colspan="8">${g.titre} <span class="doux">(${g.magasins.length})</span></th></tr>` : ''}
        ${g.magasins.map(ligne).join('')}</tbody>`).join('')}
    </table></div>
    <p class="doux" style="margin-top:12px">Touchez les lettres L M M J V pour choisir les jours où appeler un magasin. Appuyez sur le nom d’un magasin pour prendre sa commande : l’appel est alors noté tout seul. Sinon, utilisez « Appelé », ou « Pas répondu » pour choisir quand le rappeler.</p>`
      : '<div class="carte vide"><p>Ajoutez ici les magasins avec leur interlocuteur et leur numéro de téléphone.</p></div>'}`;
}

// ---------- Notes des livreurs ----------
// Un manque ou un problème noté pendant la tournée : rappelé au magasin jusqu'à « Réglé ».
let signalementsOuverts = true;
const signalements = nom => donnees.signalements.filter(s => memeNom(s.magasin, nom));
const ligneSignalement = s => `<span class="qui"><span>${esc(s.texte)}</span><small class="doux">${esc(s.livreur)}, livraison du ${enDate(s.jour, { weekday: 'long', day: 'numeric', month: 'long' })}</small></span>
  <button type="button" class="btn" data-regle="${s.id}" aria-label="Note réglée pour ${esc(s.magasin)}">Réglé</button>`;
function listeSignalements() {
  const liste = donnees.signalements;
  return liste.length ? `
    <details class="legende-secteurs signalements" id="signalements" ${signalementsOuverts ? 'open' : ''}><summary>Notes des livreurs <span class="pastille">${liste.length}</span></summary>
      <ul>${liste.map(s => {
        const m = donnees.magasins.find(x => memeNom(x.nom, s.magasin));
        return `<li><b class="ou">${m ? `<a href="#/appel/${m.id}">${esc(s.magasin)}</a>` : esc(s.magasin)}</b>${ligneSignalement(s)}</li>`; }).join('')}</ul>
    </details>` : '';
}

// ---------- Magasins à rappeler ----------
// Un magasin qui n'a pas répondu garde l'heure du prochain essai ; le plus urgent est en haut.
let rappelsOuverts = false;
const aRappeler = () => donnees.magasins.filter(m => m.rappel).sort((a, b) => a.rappel.localeCompare(b.rappel) || a.nom.localeCompare(b.nom, 'fr'));
const enRetard = m => m.rappel <= maintenant();
const moment = () => aujourdhui() + '|' + donnees.magasins.filter(m => m.rappel && enRetard(m)).length;
const heure = t => t.slice(11).replace(':', ' h ');
function quandRappel(m) {
  const j = m.rappel.slice(0, 10), a = aujourdhui();
  const nom = j === a ? 'aujourd’hui' : j === decaler(a, 1) ? 'demain' : j === decaler(a, -1) ? 'hier' : enDate(j, { weekday: 'long', day: 'numeric', month: 'long' });
  return `${nom} à ${heure(m.rappel)}`;
}
function listeRappels() {
  const liste = aRappeler(), retard = liste.filter(enRetard).length;
  const resume = !liste.length ? '<span class="doux">aucun</span>'
    : `<span class="pastille">${liste.length}</span><span class="suite ${retard ? 'retard' : 'doux'}">${retard ? `${retard} à rappeler maintenant` : `prochain : ${esc(liste[0].nom)}, ${quandRappel(liste[0])}`}</span>`;
  return `
    <details class="legende-secteurs rappels ${retard ? 'urgent' : ''}" id="rappels" ${rappelsOuverts ? 'open' : ''}><summary>À rappeler ${resume}</summary>
      ${liste.length ? `<ol>${liste.map(m => `
        <li class="${enRetard(m) ? 'retard' : ''}"><span class="heure"><b class="nb">${heure(m.rappel)}</b><small>${enRetard(m) && m.rappel.startsWith(aujourdhui()) ? 'maintenant' : quandRappel(m).split(' à ')[0]}</small></span>
          <span class="qui"><a href="#/appel/${m.id}"><b>${esc(m.nom)}</b></a><span>${[esc(m.interlocuteur), tel(m)].filter(Boolean).join(' · ')}</span>${note(m.note)}</span>
          <span class="ligne"><button class="btn principal" data-appele="${m.id}" aria-label="${esc(m.nom)} a répondu">A répondu</button><button class="btn" data-rappeler="${m.id}" aria-label="Changer l’heure de rappel de ${esc(m.nom)}">Reporter</button><button class="btn" data-plus-rappeler="${m.id}" aria-label="Retirer ${esc(m.nom)} des rappels">Retirer</button></span></li>`).join('')}</ol>`
        : '<p class="doux">Aucun magasin à rappeler. Quand un magasin ne répond pas, touchez « Pas répondu » sur sa ligne.</p>'}
    </details>`;
}

// Fenêtre du choix de l'heure. Elle est hors de la page : une mise à jour de la liste ne la ferme pas.
const fenetre = document.body.appendChild(document.createElement('dialog'));
fenetre.className = 'choix-rappel';
fenetre.setAttribute('aria-labelledby', 'titre-rappel');
let idRappel = null;
const ecrire = d => d.toLocaleString('sv-SE').slice(0, 16).replace(' ', 'T');
const dans = minutes => ecrire(new Date(Math.ceil((Date.now() + minutes * 6e4) / 3e5) * 3e5)); // arrondi à 5 minutes
function ouvrirRappel(id) {
  const m = donnees.magasins.find(x => x.id === id), demain = ouvre(decaler(aujourdhui(), 1));
  const propose = m.rappel && !enRetard(m) ? m.rappel : dans(60);
  const choix = [['Dans 30 min', dans(30)], ['Dans 1 heure', dans(60)], ['Dans 2 heures', dans(120)],
    [`${demain === decaler(aujourdhui(), 1) ? 'Demain' : JOURS[rang(demain)]} matin`, demain + 'T09:00']];
  idRappel = id;
  fenetre.innerHTML = `
    <form novalidate><h2 id="titre-rappel">Rappeler ${esc(m.nom)}</h2>
      <div class="rapides">${choix.map(([t, v]) => `<button type="button" class="btn" data-quand="${v}">${t}<small>${heure(v)}</small></button>`).join('')}</div>
      <p class="doux">Ou choisissez le moment :</p>
      <div class="precis"><label>Jour<input type="date" name="date" min="${aujourdhui()}" value="${propose.slice(0, 10)}"></label>
        <label>Heure<input type="time" name="heure" value="${propose.slice(11)}"></label></div>
      <p class="depasse" id="erreur-rappel" role="alert" hidden></p>
      <div class="ligne"><button type="button" class="btn" data-fermer="1">Annuler</button><button class="btn principal">Enregistrer</button></div>
    </form>`;
  fenetre.showModal();
}
function noterRappel(id, rappel) {
  const m = donnees.magasins.find(x => x.id === id);
  if (!m) return dire('Ce magasin n’est plus dans la liste.', true);
  m.rappel = rappel || null;
  dire(rappel ? `${m.nom} : à rappeler ${quandRappel(m)}.` : `${m.nom} retiré des rappels.`);
  agir('/api/magasins/' + id, 'PUT', { rappel });
  if (location.hash.startsWith('#/appel/')) location.hash = '#/magasins'; // choisi pendant l'appel : retour à la liste
  else if (!saisie) afficher();
}
fenetre.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (e.target === fenetre || b?.dataset.fermer) fenetre.close();
  else if (b?.dataset.quand) { fenetre.close(); noterRappel(idRappel, b.dataset.quand); }
});
fenetre.addEventListener('submit', e => {
  e.preventDefault();
  const { date, heure: h } = e.target.elements, t = `${date.value}T${h.value}`, erreur = document.getElementById('erreur-rappel');
  erreur.textContent = !date.value || !h.value ? 'Indiquez le jour et l’heure.' : t <= maintenant() ? 'Cette heure est déjà passée.' : '';
  erreur.hidden = !erreur.textContent;
  if (!erreur.hidden) return;
  fenetre.close();
  noterRappel(idRappel, t);
});

// Légende des secteurs : un rappel repliable, modifiable à la main.
let legendeOuverte = false, legendeEdition = false, brouillon = null; // brouillon : texte en cours de frappe
function legendeSecteurs() {
  const lignes = (donnees.secteurs || '').split('\n').filter(Boolean);
  return `
    <details class="legende-secteurs" id="legende" ${legendeOuverte ? 'open' : ''}><summary>Secteurs de livraison${lignes.length ? ` <span class="doux">(${lignes.length})</span>` : ''}</summary>
      ${legendeEdition ? `<form id="form-secteurs"><label>Une ligne par secteur<textarea id="texte-secteurs" rows="${Math.max(5, lignes.length + 2)}" maxlength="5000"
        placeholder="1 : Vienne (Poitiers, Châtellerault)&#10;2 : Manche (Avranches, Granville)">${esc(brouillon ?? lignes.join('\n'))}</textarea></label>
        <div class="ligne"><button class="btn principal">Enregistrer</button><button type="button" class="btn" id="annuler-secteurs">Annuler</button></div></form>`
      : `${lignes.length ? `<ul>${lignes.map(l => {
          const m = l.match(/^(\d+)\s*[:=–—-]?\s*(.*)$/);
          return `<li>${m ? `<b class="num-secteur">${esc(m[1])}</b><span>${esc(m[2])}</span>` : `<span>${esc(l)}</span>`}</li>`; }).join('')}</ul>`
        : '<p class="doux">Aucune légende pour l’instant.</p>'}
        <button class="btn" id="modifier-secteurs">Modifier la légende</button>`}
    </details>`;
}

async function enregistrerSecteurs(f) {
  const texte = f.querySelector('textarea').value;
  f.querySelectorAll('button').forEach(b => { b.disabled = true; });
  try {
    await modifier('/api/secteurs', 'PUT', { texte });
  } catch (e) {
    f.querySelectorAll('button').forEach(b => { b.disabled = false; });
    return dire(e.message, true);
  }
  legendeEdition = false;
  brouillon = null;
  dire('Légende enregistrée.');
  afficher();
}
// <details> ne remonte pas l'événement « toggle » : on l'écoute à la capture.
vue.addEventListener('toggle', e => { if (e.target.id === 'legende') legendeOuverte = e.target.open; else if (e.target.id === 'rappels') rappelsOuverts = e.target.open; else if (e.target.id === 'signalements') signalementsOuverts = e.target.open; }, true);

// Cache les lignes qui ne correspondent pas à la recherche, et les titres de jour devenus vides.
function filtrerCarnet() {
  const parId = new Map(donnees.magasins.map(m => [m.id, m]));
  vue.querySelectorAll('.carnet tbody').forEach(t => {
    let un = false;
    t.querySelectorAll('tr[data-id]').forEach(l => { l.hidden = !visible(parId.get(+l.dataset.id)); un ||= !l.hidden; });
    const titre = t.querySelector('.titre-groupe');
    if (titre) titre.hidden = !un;
  });
}

function ouvrirMagasin(id) {
  const m = id && donnees.magasins.find(x => x.id === id);
  if (id && !m) { location.hash = '#/magasins'; return; }
  saisie = { magasin: m ? id : null };
  vue.innerHTML = `
    <form id="magasin" novalidate autocomplete="off">
      <div class="entete"><a class="btn" href="#/magasins">‹ Annuler</a><h1>${m ? 'Modifier le magasin' : 'Nouveau magasin'}</h1></div>
      <div class="champs">
        <label>Nom du magasin<input name="nom" maxlength="100" value="${m ? esc(m.nom) : ''}"></label>
        <label>Interlocuteur<input name="interlocuteur" maxlength="100" value="${m ? esc(m.interlocuteur) : ''}" placeholder="Personne à demander"></label>
        <label>Téléphone<input name="telephone" type="tel" maxlength="40" value="${m ? esc(m.telephone) : ''}"></label>
        <label>Adresse<input name="adresse" maxlength="200" value="${m ? esc(m.adresse || '') : ''}" placeholder="Pour la carte des tournées"></label>
        <label>Note<input name="note" maxlength="200" value="${m ? esc(m.note) : ''}" placeholder="Ex. : à appeler"></label>
        <label>Dernier appel<input name="appel" type="date" max="${aujourdhui()}" value="${m?.dernier_appel?.slice(0, 10) || ''}"></label>
        <fieldset class="jours-champ"><legend>Jours où appeler ce magasin</legend><div class="ligne">${JOURS.slice(0, 5).map((x, i) => `
          <label class="choix-jour j${i + 1}"><input type="checkbox" name="jours_appel" value="${i + 1}" ${m?.jours_appel?.includes(String(i + 1)) ? 'checked' : ''}>${x}</label>`).join('')}</div></fieldset>
      </div>
      <div class="pied"><div class="total">${m ? `<button type="button" class="btn danger" data-supprimer-magasin="${m.id}">Supprimer</button>` : ''}</div>
        ${m ? '' : '<button class="btn" name="suite" value="1">Enregistrer et ajouter un autre</button>'}
        <button class="btn principal">Enregistrer</button></div>
    </form>`;
  if (!m) vue.querySelector('[name=nom]').focus();
  scrollTo(0, 0);
}

async function enregistrerMagasin(f, suite) {
  const { nom, interlocuteur, telephone, adresse, note, appel } = f.elements, id = saisie.magasin;
  if (!nom.value.trim()) { nom.focus(); return dire('Indiquez le nom du magasin.', true); }
  const boutons = f.querySelectorAll('.pied button');
  boutons.forEach(b => { b.disabled = true; });
  try {
    await modifier(`/api/magasins${id ? '/' + id : ''}`, id ? 'PUT' : 'POST',
      {
        nom: nom.value, interlocuteur: interlocuteur.value, telephone: telephone.value, adresse: adresse.value, note: note.value,
        jours_appel: [...f.querySelectorAll('[name=jours_appel]:checked')].map(x => x.value).join(''),
        ...(appel.value !== appel.defaultValue && { dernier_appel: appel.value }), // sinon on garde l'heure déjà notée
      });
  } catch (e) {
    boutons.forEach(b => { b.disabled = false; });
    return dire(e.message, true);
  }
  dire(`${nom.value.trim()} enregistré.`);
  if (!f.isConnected) return;
  const cible = suite ? '#/magasin' : '#/magasins';
  if (location.hash === cible) afficher(); else location.hash = cible;
}

// ---------- Commandes ----------
function vueCommandes() {
  const liste = commandes().sort(parNom);
  if (!liste.length) return aucune;
  const actives = liste.filter(x => !x.o.termine), finies = liste.filter(x => x.o.termine);
  const prets = Object.entries(donnees.jours).flatMap(([date, l]) => l.filter(c => charge(c) && !fini(c)).map(c => ({ c, date })));
  return `
    ${prets.map(({ c, date }) => `<div class="carte ligne rappel"><span style="flex:1 1 220px"><b>${esc(nomCamion(c))}</b> (${enDate(date, { weekday: 'long', day: 'numeric', month: 'long' })}) est entièrement chargé. Terminez-le pour retirer ses magasins de la liste.</span>
      <button class="btn principal" data-terminer="${c.numero}" data-date="${date}">Terminer</button></div>`).join('')}
    <div class="entete"><div style="flex:1 1 200px">${pluriel(actives.length, 'commande')} en cours · <b class="nb">${total(actives.flatMap(x => x.o.lignes))}</b></div>
      <a class="btn principal" href="#/saisie">Nouvelle commande</a></div>
    ${actives.length ? '' : '<div class="carte vide">Toutes les commandes de la semaine sont terminées.</div>'}
    <ul class="liste">${actives.map(({ o, c, date }) => `
      <li class="carte prep bande ${c ? couleur(c) : 'c0'}">
        <div class="corps"><h2>${esc(o.magasin)}</h2>
          <div><b class="nb">${total(o.lignes)}</b> ${badge(c, date)}${complet(o) ? ' <span class="prise">Chargé</span>' : ''}</div>
          ${note(o.note)}</div>
        <div class="ligne">
          ${menuCamions(o, c, date)}
          <button class="btn" data-detail="${o.id}" aria-expanded="${detailles.has(o.id)}">Détail</button>
          <button class="btn" data-note="${o.id}">Note</button>
          <a class="btn" href="#/saisie/${o.id}">Modifier</a>
          <button class="btn danger" data-supprimer="${o.id}">Supprimer</button></div>
        ${detailles.has(o.id) ? detail(o) : ''}
      </li>`).join('')}</ul>
    ${finies.length ? `<details class="variete" style="margin-top:20px"><summary><span><b>Terminées</b></span><span class="nb" style="text-align:right">${pluriel(finies.length, 'commande')} · ${total(finies.flatMap(x => x.o.lignes))}</span></summary>
      <ul>${finies.map(({ o, c, date }) => `<li style="align-items:center"><span>${esc(o.magasin)} · <span class="nb">${total(o.lignes)}</span> ${badge(c, date)}</span>
        <button class="btn" data-rouvrir="${o.id}">Remettre en cours</button></li>`).join('')}</ul></details>` : ''}`;
}

// ---------- Répartition ----------
const choisies = new Set(); // commandes cochées, à placer ensemble dans un camion
let listeOuverte = true;
let chercheAttente = ''; // recherche dans « À répartir »

// « 1 GAMM VERT … » est dans le secteur 1. Un nombre seul cherche le secteur ; sinon on cherche dans le nom.
const secteur = nom => (nom.match(/^(\d+)\s/) || [])[1];
const trouve = (nom, q) => !q || (/^\d+$/.test(q) ? secteur(nom) !== undefined && +secteur(nom) === +q : nom.toLowerCase().includes(q.toLowerCase()));
// Le poids affiché en haut de la liste est celui des magasins trouvés, ou de tous sans recherche.
const affichees = () => donnees.a_repartir.filter(o => !listeOuverte || trouve(o.magasin, chercheAttente));
const poidsAttente = () => total(affichees().flatMap(o => o.lignes));
function filtrerAttente() {
  let vus = 0, tous = 0;
  const poidsVus = document.getElementById('poids-attente');
  if (poidsVus) poidsVus.textContent = poidsAttente();
  vue.querySelectorAll('.attente-liste [data-glisser]').forEach(l => {
    l.hidden = !trouve(l.dataset.nom, chercheAttente);
    tous++; vus += !l.hidden;
  });
  const info = document.getElementById('info-cherche');
  if (info) info.textContent = infoCherche(vus, tous);
  if (carteOuverte) montrerCarte();
}
// Vue carte : les magasins de « À répartir » ; la recherche y cache les mêmes que dans la liste. Rien n'est téléchargé tant qu'on n'a pas touché le bouton.
let carteOuverte = false, carteChoix = null, calqueChoix = null, cadreChoix = '', dessinChoix = '', chargementCarte = null;
const zoneCarte = document.createElement('section'); // gardée d'un affichage à l'autre, pour ne pas perdre le zoom
zoneCarte.className = 'carte-choix';
zoneCarte.innerHTML = '<div class="plan-choix"></div><div class="info-carte" aria-live="polite"></div>';

function chargerLeaflet() {
  const ajouter = (balise, attributs) => new Promise((ok, non) => {
    const x = Object.assign(document.createElement(balise), attributs, { crossOrigin: '', onload: ok });
    x.onerror = () => { x.remove(); non(); };
    document.head.append(x);
  });
  return Promise.all([
    ajouter('link', { rel: 'stylesheet', integrity: 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=', href: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css' }),
    ajouter('script', { integrity: 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=', src: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js' }),
  ]);
}

// La fiche d'un magasin. Si le nom exact n'existe pas, on compare sans le numéro de secteur, à condition qu'une seule fiche corresponde.
function ficheDe(nom) {
  const exacte = donnees.magasins.find(m => memeNom(m.nom, nom));
  if (exacte) return exacte;
  const court = n => n.trim().replace(/^\d+\s+/, '');
  const proches = donnees.magasins.filter(m => memeNom(court(m.nom), court(nom)));
  return proches.length === 1 ? proches[0] : undefined;
}

async function montrerCarte() {
  const place = document.getElementById('place-carte');
  if (zoneCarte.parentNode !== place) place.append(zoneCarte);
  const info = zoneCarte.querySelector('.info-carte');
  if (!window.L) {
    info.textContent = 'Chargement de la carte…';
    try { await (chargementCarte ||= chargerLeaflet()); } catch {
      chargementCarte = null;
      info.textContent = 'La carte ne se charge pas. Vérifiez la connexion, puis touchez « Masquer la carte » et « Vue carte » pour réessayer.';
      return;
    }
  }
  if (!zoneCarte.isConnected) return; // carte refermée ou page quittée pendant le chargement
  if (!carteChoix) {
    carteChoix = L.map(zoneCarte.querySelector('.plan-choix'), { zoomSnap: 0.5 }).setView([48, -0.5], 7);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; contributeurs OpenStreetMap' }).addTo(carteChoix);
    calqueChoix = L.featureGroup().addTo(carteChoix);
  }
  const liste = affichees().sort((a, b) => a.magasin.localeCompare(b.magasin, 'fr')).map(o => ({ o, m: ficheDe(o.magasin) }));
  const places = liste.filter(x => x.m && x.m.lat != null), sans = liste.filter(x => !places.includes(x));
  const coches = places.filter(x => choisies.has(x.o.id)).length;
  info.innerHTML = !liste.length ? (donnees.a_repartir.length ? 'Aucun magasin ne correspond à la recherche.' : 'Aucune commande à répartir.')
    : `<b>${pluriel(places.length, 'magasin')} sur la carte</b>${coches ? ` · <span class="legende-coche">${coches} coché${coches > 1 ? 's' : ''}</span>` : ''}${places.length ? ' · touchez un repère pour voir son nom' : ''}${sans.length ? `
      <p class="sans-lieu"><b>Sans position connue :</b> ${sans.map(x => esc(x.o.magasin)).join(', ')}. Leur adresse se place dans Circuit, une fois le magasin dans un camion.</p>` : ''}`;
  carteChoix.invalidateSize();
  const cadre = places.map(({ o, m }) => [o.id, m.lat, m.lng].join()).join('|');
  const dessin = places.map(({ o, m }) => [o.id, m.lat, m.lng, choisies.has(o.id), o.magasin, total(o.lignes)].join()).join('|');
  if (dessin !== dessinChoix) {
    dessinChoix = dessin;
    calqueChoix.clearLayers();
    for (const { o, m } of places) {
      const coche = choisies.has(o.id);
      L.marker([m.lat, m.lng], { title: o.magasin, alt: o.magasin, zIndexOffset: coche ? 1000 : 0, icon: L.divIcon({ className: 'repere', iconSize: [30, 30], iconAnchor: [15, 15], html: `<span class="point-choix ${coche ? 'retenu' : ''}">${esc(secteur(o.magasin) || '●')}</span>` }) })
        .bindPopup(`<b>${esc(o.magasin)}</b><br>${total(o.lignes)}${m.adresse ? `<br>${esc(m.adresse)}` : ''}`).addTo(calqueChoix);
    }
  }
  // On ne recadre que si les magasins affichés changent : cocher garde le zoom en cours.
  if (cadre === cadreChoix) return;
  cadreChoix = cadre;
  if (places.length) carteChoix.fitBounds(calqueChoix.getBounds(), { paddingTopLeft: [60, 30], paddingBottomRight: [30, 35], maxZoom: 13, animate: false }); // sans animation : en tapant vite, le cadrage serait ignoré
}

const infoCherche = (vus, tous) => chercheAttente ? (vus ? `${vus} sur ${tous}` : 'Aucun magasin') : '';

function vueRepartition() {
  const attente = enAttente().sort(parNom).map(x => x.o);
  for (const id of choisies) if (!attente.some(o => o.id === id)) choisies.delete(id);
  const lignes = attente.filter(o => choisies.has(o.id)).flatMap(o => o.lignes), n = choisies.size;
  const titre = enDate(jour, { weekday: 'long', day: 'numeric', month: 'long' });
  return `
    ${carteOuverte ? '<div id="place-carte"></div>' : ''}
    <div class="atelier">
      <section class="attente-liste">
        <button class="volet" id="volet" aria-expanded="${listeOuverte}"><span>${listeOuverte ? '▾' : '▸'} À répartir <span class="pastille">${attente.length}</span></span>
          <small class="nb" id="poids-attente" aria-live="polite">${poidsAttente()}</small></button>
        ${listeOuverte && attente.length ? `<div class="cherche-attente"><input id="cherche-attente" type="search" value="${esc(chercheAttente)}" placeholder="Secteur ou nom" aria-label="Chercher dans À répartir : numéro de secteur ou nom" autocomplete="off"><small id="info-cherche" class="doux" aria-live="polite">${infoCherche(attente.filter(o => trouve(o.magasin, chercheAttente)).length, attente.length)}</small></div>` : ''}
        ${listeOuverte ? `<div class="defile" data-defile="attente">${attente.map(o => `
          <label class="choisir" draggable="true" data-glisser="${o.id}" data-nom="${esc(o.magasin)}" ${trouve(o.magasin, chercheAttente) ? '' : 'hidden'}><input type="checkbox" data-choisir="${o.id}" ${choisies.has(o.id) ? 'checked' : ''}>
            <span><b>${esc(o.magasin)}</b><b class="nb poids">${total(o.lignes)}</b>${note(o.note)}</span></label>`).join('')
          || '<p class="doux" style="padding:16px;margin:0">Toutes les commandes sont dans un camion.</p>'}</div>` : ''}
      </section>
      <section class="quais">
        <div class="consigne"><span>${n ? `<b>${pluriel(n, 'commande')} · <span class="nb">${total(lignes)}</span></b> : appuyez sur un camion` : `Camions du <b>${titre}</b>${attente.length ? '. Cochez des commandes à gauche.' : ''}`}</span>
          ${n ? '<button class="btn" id="annuler-choix">Annuler</button>' : ''}</div>
        <div class="defile tuiles" data-defile="camions">${camions().map(c => {
          const plus = exces(c, poids(lignes));
          return `
          <button class="tuile ${couleur(c)} ${plus > 0 ? 'trop' : ''}" data-vers="${c.numero}">
            <b>${esc(nomCamion(c))}</b><strong class="nb">${total(toutes(c))}</strong>
            <small>${pluriel(c.commandes.length, 'commande')}${c.limite ? ` · limite ${kg(c.limite)} kg` : ''}</small>
            ${n ? `<small class="apres nb">→ ${total([...toutes(c), ...lignes])}</small>` : ''}
            ${plus > 0 ? `<small class="alerte">${kg(plus)} kg en trop</small>` : ''}</button>`; }).join('')}
        </div>
      </section>
    </div>
    <h2 style="margin-top:28px">Détail des camions du ${titre}</h2>
    <p class="doux">Dans chaque camion, le n° 1 est livré en premier, donc chargé en dernier. L’ordre se change dans <a href="/circuit">Circuit</a>. « Enlever » remet un magasin dans « À répartir ».</p>
    <div class="camions">${camions().map(carteCamion).join('')}</div>
    <button class="btn" id="ajout-camion" style="width:100%;margin-top:16px">Ajouter un camion</button>`;
}

const imprimer = c => `<button class="btn" data-imprimer="${c.numero}">Imprimer la feuille</button>`;
// L'ordre a pu changer dans Circuit à l'instant : on le relit avant d'imprimer.
async function imprimerFeuille(n) {
  await file;
  await actualiser().catch(() => {});
  document.getElementById('feuille').innerHTML = feuille(camion(n));
  print();
}
const renommer = c => `<button class="btn" data-nommer="${c.numero}">Renommer</button>`;

function carteCamion(c) {
  const n = c.commandes.length;
  const retirable = c.numero > donnees.par_defaut && c.numero === camions().length && !n;
  return `
    <section class="carte bande ${couleur(c)} ${exces(c) > 0 ? 'trop' : ''}">
      <div class="tete"><h2>${esc(nomCamion(c))}</h2>${poidsCamion(c)}</div>
      ${depassement(c)}
      ${n ? `<ol class="tournee">${c.commandes.map(o => `
        <li><span class="num">${o.position}</span>
          <div class="corps"><b>${esc(o.magasin)}</b><br><span class="doux nb">${total(o.lignes)}</span></div>
          ${o.termine ? '<span class="prise">Terminé</span>' : `
          <div class="gestes"><button class="btn danger" data-enlever="${o.id}" aria-label="Remettre ${esc(o.magasin)} à répartir">Enlever</button></div>`}</li>`).join('')}</ol>` : '<p class="doux">Vide</p>'}
      <div class="ligne">${renommer(c)}
        ${c.limite ? '' : `<button class="btn" data-limite="${c.numero}">Limite de poids</button>`}
        ${n ? imprimer(c) : ''}
        ${retirable ? `<button class="btn danger" data-retirer="${c.numero}">Retirer</button>` : ''}</div>
    </section>`;
}

// ---------- Totaux par variété ----------
const choixTotaux = new Map(); // id de commande -> sélectionnée ou non, si l'utilisateur y a touché
const comptee = o => choixTotaux.get(o.id) ?? !o.termine; // par défaut : ce qui n'est pas terminé

function vueTotaux() {
  const tout = commandes().sort(parNom);
  if (!tout.length) return aucune;
  const liste = tout.filter(x => comptee(x.o));
  const categorie = new Map(catalogue.produits.map(p => [p.nom.toLowerCase(), p.categorie]));
  const groupes = new Map([...new Set(catalogue.produits.map(p => p.categorie)), 'Hors liste'].map(c => [c, new Map()]));
  for (const { o } of liste) for (const l of o.lignes) {
    const g = groupes.get(categorie.get(l.produit.toLowerCase()) || 'Hors liste'), cle = l.produit.toLowerCase() + (l.kg_caisse === GRANDE ? '|grande' : '');
    if (!g.has(cle)) g.set(cle, { nom: l.produit, titre: nomLigne(l), lignes: [], magasins: [] });
    const v = g.get(cle);
    v.lignes.push(l);
    v.magasins.push([o.magasin, l]);
  }
  const vide = t => t || '0 caisse';
  return `
    <div class="entete" style="margin-bottom:10px"><h2 style="flex:1 1 200px">Magasins à additionner</h2>
      <button class="btn" data-tous="1">Tout sélectionner</button><button class="btn" data-tous="0">Tout désélectionner</button></div>
    ${['', ...joursAffiches()].map(g => {
      const l = tout.filter(x => x.date === g);
      return l.length ? `<div class="groupe-jour"><button class="btn" data-groupe="${g}" aria-pressed="${l.every(x => comptee(x.o))}">${g ? JOURS[rang(g)] : 'À répartir'}</button>
      <div class="ligne puces">${l.map(({ o }) => `
        <button class="puce" data-compter="${o.id}" aria-pressed="${comptee(o)}"><b>${esc(o.magasin)}</b><small class="nb">${vide(enCaisses(o.lignes))}${o.termine ? ' · terminé' : ''}</small></button>`).join('')}</div></div>` : ''; }).join('')}
    <p class="somme">${liste.length ? `Total pour ${liste.length === tout.length ? (liste.length > 1 ? `les ${liste.length} commandes` : '1 commande') : `${pluriel(liste.length, 'commande')} sur ${tout.length}`} : <b class="nb">${vide(enCaisses(liste.flatMap(x => x.o.lignes)))}</b>` : 'Sélectionnez un jour ou des magasins.'}</p>
    ${[...groupes].filter(([, g]) => g.size).map(([cat, g]) => `
      <section class="groupe"><div class="tete" style="margin-bottom:8px"><h2>${esc(cat)}</h2><b class="nb">${vide(enCaisses([...g.values()].flatMap(v => v.lignes)))}</b></div>
        ${[...g.values()].sort((a, b) => a.nom.localeCompare(b.nom, 'fr')).map(v => `
          <details class="variete"><summary><span>${v.titre}</span><small class="doux">${pluriel(v.magasins.length, 'commande')}</small><b class="nb">${vide(enCaisses(v.lignes))}</b></summary>
            <ul>${v.magasins.sort((a, b) => b[1].quantite - a[1].quantite).map(([m, l]) => `<li><span>${esc(m)}</span><span class="nb">${vide(enCaisses([l]))}</span></li>`).join('')}</ul></details>`).join('')}
      </section>`).join('')}`;
}

// ---------- Chargement ----------
function vueChargement() {
  const pleins = camions().filter(c => c.commandes.length && !fini(c)), finis = camions().filter(fini);
  const reste = donnees.a_repartir.length;
  return `
    ${reste ? `<div class="carte ligne attente-carte" style="margin-bottom:16px"><span style="flex:1 1 220px"><b>${pluriel(reste, 'commande')}</b> ${reste > 1 ? 'ne sont' : 'n’est'} dans aucun camion.</span><a class="btn" href="#/repartition">Répartir</a></div>` : ''}
    ${pleins.length || finis.length ? '' : `<div class="carte vide">Aucun camion à charger le ${dateLongue()}.</div>`}
    <div class="camions">${pleins.map(c => `
      <section class="carte bande ${couleur(c)}">
        <div class="tete"><h2>${esc(nomCamion(c))}</h2><span class="nb">${pluriel(c.commandes.length, 'magasin')}</span></div>
        ${etat(c)}
        <div class="ligne"><a class="btn ${charge(c) ? '' : 'principal'}" href="#/camion/${c.numero}">${charge(c) ? 'Revoir' : 'Charger'}</a>
          ${charge(c) ? `<button class="btn principal" data-terminer="${c.numero}">Terminer ce camion</button>` : ''}${renommer(c)}</div>
      </section>`).join('')}</div>
    ${finis.length ? `<h2 style="margin:28px 0 10px">Camions terminés</h2>${finis.map(c => `
      <div class="carte ligne bande ${couleur(c)}" style="margin-bottom:8px"><span style="flex:1 1 220px"><b>${esc(nomCamion(c))}</b> · ${pluriel(c.commandes.length, 'magasin')} · <span class="nb">${total(toutes(c))}</span></span>
        <a class="btn" href="#/camion/${c.numero}">Ouvrir</a>
        <button class="btn" data-reprendre="${c.numero}">Remettre en cours</button></div>`).join('')}` : ''}`;
}

// ---------- Chargement d'un camion ----------
function vueCamion(n) {
  const c = camion(n);
  return `
    <div class="entete">
      <a class="btn" href="#/chargement">‹ Camions</a>
      <h1>${esc(nomCamion(c))}<br><small class="doux">${dateLongue()}</small></h1>
      ${c.commandes.length ? imprimer(c) : ''}${renommer(c)}
      <a class="btn" href="#/repartition">Modifier la répartition</a>
    </div>
    ${charge(c) ? `<div class="carte ligne rappel"><span style="flex:1 1 220px"><b>${fini(c) ? 'Ce camion est terminé.' : 'Tout est chargé.'}</b>${fini(c) ? '' : ' Terminez le camion pour retirer ses magasins des commandes en cours.'}</span>
      ${fini(c) ? `<button class="btn" data-reprendre="${n}">Remettre en cours</button>` : `<button class="btn principal" data-terminer="${n}">Terminer ce camion</button>`}</div>` : ''}
    ${c.commandes.length ? chargement(c) : '<div class="carte vide"><p>Aucun magasin dans ce camion.</p><a class="btn principal" href="#/repartition">Répartir les commandes</a></div>'}
    <div class="camions" style="margin-top:20px">${blocExtras(c, 'plus')}${blocExtras(c, 'retour')}</div>`;
}

// ---------- Les « + » et les retours ----------
const EXTRAS = {
  plus: ['Les +', 'Caisses emportées en plus des commandes, au cas où.'],
  retour: ['Retours', 'Caisses rendues par les magasins. Le nombre est facultatif.'],
};
const extras = (c, sorte) => c.extras.filter(e => e.sorte === sorte);

function blocExtras(c, sorte) {
  const liste = extras(c, sorte), groupes = [...new Set(catalogue.produits.map(p => p.categorie))];
  const bouton = (e, caisses, signe, mot) => `<button class="btn carre" data-extra="${sorte}" data-camion="${c.numero}" data-produit-extra="${esc(e.produit)}" data-caisses="${caisses}" aria-label="${mot} ${esc(e.produit)}">${signe}</button>`;
  return `
    <section class="carte"><div class="tete"><h2>${EXTRAS[sorte][0]}</h2>${liste.some(e => e.caisses) ? `<b>${pluriel(liste.reduce((s, e) => s + (e.caisses || 0), 0), 'caisse')}</b>` : ''}</div>
      <p class="doux" style="margin:0">${EXTRAS[sorte][1]}</p>
      ${liste.length ? `<ul class="tournee">${liste.map(e => `
        <li><div class="corps"><b>${esc(e.produit)}</b></div>
          ${e.caisses > 1 ? bouton(e, e.caisses - 1, '−', 'Une caisse de moins :') : ''}
          <b class="nb">${e.caisses === null ? '' : kg(e.caisses)}</b>${bouton(e, (e.caisses || 0) + 1, '+', 'Une caisse de plus :')}
          ${bouton(e, 0, '×', 'Enlever')}</li>`).join('')}</ul>` : ''}
      <form class="ligne extra" data-sorte="${sorte}" data-camion="${c.numero}" novalidate autocomplete="off">
        <select name="produit" aria-label="Variété">${groupes.map(g => `<optgroup label="${g}">${catalogue.produits.filter(p => p.categorie === g).map(p =>
          `<option>${esc(p.nom)}</option>`).join('')}</optgroup>`).join('')}<option value="">Autre produit…</option></select>
        <input name="caisses" inputmode="decimal" aria-label="Nombre de caisses" placeholder="Caisses">
        <button class="btn">Ajouter</button></form>
    </section>`;
}

// caisses : le nouveau nombre, null = sans quantité, 0 = enlever.
function reglerExtra(n, sorte, produit, caisses) {
  const c = camion(n), e = c.extras.find(x => x.sorte === sorte && memeNom(x.produit, produit));
  if (caisses === 0) c.extras = c.extras.filter(x => x !== e);
  else if (e) e.caisses = caisses;
  else c.extras.push({ sorte, produit, caisses });
  afficher();
  agir(`/api/camions/${jour}/${n}/extras`, 'PUT', { sorte, produit, caisses });
}

function ajouterExtra(f) {
  const { sorte, camion: numero } = f.dataset, saisi = f.elements.caisses.value.trim(), n = saisi ? nombre(saisi) : null;
  if (saisi ? !(n > 0) : sorte === 'plus') { f.elements.caisses.focus(); return dire('Indiquez le nombre de caisses.', true); }
  const produit = (f.elements.produit.value || prompt('Nom du produit') || '').trim().replace(/\s+/g, ' ');
  if (!produit) return;
  const e = extras(camion(+numero), sorte).find(x => memeNom(x.produit, produit));
  reglerExtra(+numero, sorte, e ? e.produit : produit, e && e.caisses !== null && n !== null ? e.caisses + n : n ?? e?.caisses ?? null);
}

// ---------- Feuille du camion, au format de la feuille papier ----------
function feuille(c) {
  const pieces = l => somme(l, false) ? ` + ${kg(somme(l, false))} p.` : '', p = l => kg(poids(l)) + pieces(l);
  const rangs = Math.max(15, c.commandes.length), jourCourt = enDate(jour, { day: '2-digit', month: '2-digit' });
  const article = e => `<li>${e.caisses === null ? '' : kg(e.caisses) + ' '}${esc(e.produit)}</li>`;
  return `
    <div class="f-tete"><div>JOUR : <b>${JOURS[rang(jour)]} ${jourCourt}</b></div><div>CHAUFFEUR :</div><div>CAMION : <b>${esc(nomCamion(c))}</b></div></div>
    <table class="f-magasins" style="--h:${Math.min(11.6, 174 / rangs)}mm">
      <thead><tr><th>N°</th><th>NOM DU MAGASIN</th><th>KG</th><th>SIGNATURE</th><th>COMMENTAIRES</th></tr></thead>
      <tbody>${Array.from({ length: rangs }, (_, i) => {
        const o = c.commandes[i];
        return `<tr><th>${i + 1}</th><td>${o ? esc(o.magasin) : ''}</td><td>${o ? p(o.lignes) : ''}</td><td></td><td></td></tr>`; }).join('')}
        <tr class="f-total"><th colspan="2">TOTAL</th><td>${p(toutes(c))}</td><td class="f-vide" colspan="2">${hauteur(c) ? `par ${hauteur(c)}` : ''}</td></tr></tbody></table>
    <table class="f-extras"><thead><tr><th>les +</th><th>retours:</th></tr></thead>
      <tbody><tr><td><ul>${extras(c, 'plus').map(article).join('')}</ul></td><td><ul>${extras(c, 'retour').map(article).join('')}</ul></td></tr></tbody></table>`;
}

function chargement(c) {
  // Le dernier livré se charge en premier, au fond.
  const ordre = [...c.commandes].reverse();
  const courant = ordre.find(o => !complet(o));
  const classe = o => complet(o) ? 'fait' : o === courant ? 'cours' : '';
  const lieu = i => ordre.length < 2 ? '' : i === 0 ? ' · au fond du camion' : i === ordre.length - 1 ? ' · près de la porte' : '';
  return `
    <div class="plan"><div class="bout">Cabine</div>
      ${ordre.map(o => `<div class="bloc ${classe(o)}"><b>${esc(o.magasin)}</b><span>${enCaisses(o.lignes)}</span></div>`).join('')}
      <div class="bout porte">Porte</div></div>
    ${etat(c)}
    <p class="somme">${hauteur(c) ? `<b class="hauteur" title="Nombre de caisses de haut">par ${hauteur(c)}</b>` : ''}<b>${enCaisses(toutes(c))}</b> à charger au total
      ${toutes(c).length ? (() => { const reste = toutes(c).filter(l => !l.charge);
        return `<span class="reste ${reste.length ? '' : 'fini'}" aria-live="polite">${reste.length ? `Reste <b>${enCaisses(reste)}</b>` : 'Tout est chargé'}</span>`; })() : ''}</p>
    <ol class="liste">${ordre.map((o, i) => `
      <li class="carte magasin ${classe(o)}">
        <div class="tete">
          <div><div class="etape">${complet(o) ? 'Chargé' : o === courant ? 'À charger maintenant' : 'Ensuite'}${lieu(i)}</div>
            <h2>${i + 1}. ${esc(o.magasin)}</h2>
            <div class="doux">Livraison n° ${o.position} · ${enCaisses(o.lignes)}</div>${note(o.note)}</div>
          <button class="btn" data-tout="${o.id}" data-valeur="${!complet(o)}">${complet(o) ? 'Tout décocher' : 'Tout cocher'}</button>
        </div>
        <div class="coches">${o.lignes.map(l => `
          <label class="coche ${l.charge ? 'ok' : ''}"><input type="checkbox" data-ligne="${l.id}" ${l.charge ? 'checked' : ''}>
            <span>${nomLigne(l)}</span><b class="nb">${enCaisses([l])}</b></label>`).join('')}</div>
      </li>`).join('')}</ol>`;
}

// ---------- Saisie d'une commande ----------
// p.quantite est en kg : on affiche des caisses, et on garde le poids exact si la case n'est pas modifiée.
const champProduit = p => `<label class="produit"><span>${esc(p.nom)}</span>
  <input data-produit="${esc(p.nom)}" data-caisse="${p.kg_caisse || ''}" data-exact="${p.quantite}" inputmode="decimal" value="${
    p.quantite === '' ? '' : String(Math.round(p.quantite / (p.kg_caisse || 1) * 100) / 100).replace('.', ',')}"><small>${p.kg_caisse ? 'caisses' : 'pièces'}<b class="nb"></b></small></label>`;

function ouvrirSaisie(id, client) {
  const o = id && trouver(id)?.o;
  if (id && !o) { location.hash = '#/'; return; }
  const retour = client ? '#/magasins' : '#/';
  saisie = { id: o ? id : null, retour, client };
  const reste = o ? [...o.lignes] : [];
  const prendre = (p, grande) => {
    const i = reste.findIndex(l => l.produit === p.nom && (l.kg_caisse === GRANDE) === grande), [l] = i < 0 ? [] : reste.splice(i, 1);
    return { nom: p.nom, kg_caisse: l ? l.kg_caisse : grande ? p.kg_grande : p.kg_caisse, quantite: l ? l.quantite : '' };
  };
  const groupes = new Map();
  for (const p of catalogue.produits) {
    if (!groupes.has(p.categorie)) groupes.set(p.categorie, { kg: p.kg_caisse, produits: [], grandes: [] });
    const g = groupes.get(p.categorie);
    g.produits.push(prendre(p, false));
    if (p.kg_grande) g.grandes.push(prendre(p, true));
  }
  const libres = reste.map(l => ({ nom: l.produit, kg_caisse: l.kg_caisse, quantite: l.quantite }));

  vue.innerHTML = `
    <form id="commande" novalidate autocomplete="off">
      <div class="entete"><a class="btn" href="${retour}">‹ Annuler</a>
        <h1>${o ? 'Modifier la commande' : 'Nouvelle commande'}</h1></div>
      <div class="champs">
        <label>Magasin<input name="magasin" list="magasins" maxlength="100" value="${o ? esc(o.magasin) : client ? esc(client.nom) : ''}" placeholder="Ex. : Sainte-Mère-Église"></label>
        <datalist id="magasins">${[...new Set([...donnees.magasins.map(m => m.nom), ...catalogue.magasins])].map(m => `<option value="${esc(m)}">`).join('')}</datalist>
        <label>Date de la commande<input type="date" name="date" value="${o ? o.jour : aujourdhui()}"></label>
        <label>Note sur la commande<input name="note" maxlength="200" value="${o ? esc(o.note) : ''}" placeholder="Facultatif"></label>
      </div>
      <div id="contact"></div>
      <div id="historique"></div>
      ${[...groupes].map(([cat, g]) => `<section class="groupe"><h2>${esc(cat)} ${g.grandes.length ? '' : `<small class="doux">caisse de ${g.kg} kg</small>`}</h2>
        ${g.grandes.length ? `<div class="ligne tailles" role="group" aria-label="Taille des caisses de ${esc(cat.toLowerCase())}">
          <button type="button" class="btn" data-taille="normale">Caisses de ${g.kg} kg <small></small></button>
          <button type="button" class="btn" data-taille="grande">Caisses de ${GRANDE} kg <small></small></button></div>` : ''}
        <div class="produits" ${g.grandes.length ? 'data-caisses="normale"' : ''}>${g.produits.map(champProduit).join('')}</div>
        ${g.grandes.length ? `<div class="produits" data-caisses="grande">${g.grandes.map(champProduit).join('')}</div>` : ''}</section>`).join('')}
      <section class="groupe"><h2>Hors liste</h2>
        <div class="produits" id="autres">${libres.map(champProduit).join('')}</div>
        <div class="ligne autre"><input id="autre-nom" maxlength="100" placeholder="Nom du produit" aria-label="Produit hors liste">
          <select id="autre-caisse" aria-label="Type de caisse"><option value="5">Caisse de 5 kg (pommes)</option><option value="14">Caisse de 14 kg (pommes)</option><option value="3">Caisse de 3 kg (poires)</option><option value="">À la pièce</option></select><button type="button" class="btn" id="autre-ajout">Ajouter ce produit</button></div>
      </section>
      <div class="pied"><div class="total" id="total"></div>
        ${o || client ? '' : '<button class="btn" name="suite" value="1">Enregistrer et saisir la suivante</button>'}
        <button class="btn principal">Enregistrer</button></div>
    </form>`;
  // Une commande uniquement en grandes caisses s'ouvre directement sur elles.
  const remplis = t => [...vue.querySelectorAll(`[data-caisses=${t}] input`)].some(i => i.value);
  choisirTaille(remplis('grande') && !remplis('normale') ? 'grande' : 'normale');
  totalSaisie();
  contact();
  if (!o) vue.querySelector(client ? '[data-produit]' : '[name=magasin]').focus();
  scrollTo(0, 0);
}

// Pommes : on passe d'une taille de caisse à l'autre, et ce qui est saisi de chaque côté est gardé.
function choisirTaille(taille) {
  vue.querySelectorAll('[data-caisses]').forEach(x => { x.hidden = x.dataset.caisses !== taille; });
  vue.querySelectorAll('[data-taille]').forEach(x => x.setAttribute('aria-pressed', x.dataset.taille === taille));
}
function allerAu(champ) {
  const groupe = champ.closest('[data-caisses]');
  if (groupe) choisirTaille(groupe.dataset.caisses);
  champ.focus();
}

// Rappelle le numéro et la note du magasin pendant l'appel.
function contact() {
  const nom = vue.querySelector('#commande [name=magasin]').value, m = donnees.magasins.find(x => memeNom(x.nom, nom));
  const autres = commandes().filter(x => x.o.id !== saisie.id && !x.o.termine && memeNom(x.o.magasin, nom));
  const infos = m ? [m.interlocuteur && `<b>${esc(m.interlocuteur)}</b>`, tel(m), note(m.note)].filter(Boolean).join(' ') : '';
  const notes = signalements(nom), connu = m || notes.length || catalogue.magasins.some(x => memeNom(x, nom));
  document.getElementById('historique').innerHTML = '';
  document.getElementById('contact').innerHTML = connu ? `<div class="carte contact">
    ${notes.length ? `<div class="signalements"><b>À ne pas oublier, noté par le livreur :</b><ul>${notes.map(s => `<li>${ligneSignalement(s)}</li>`).join('')}</ul></div>` : ''}
    ${infos ? `<div class="ligne">${infos}</div>` : ''}
    ${autres.map(({ o, c, date }) => `<div class="ligne"><span>Déjà commandé le ${courte(o.jour)} : <b class="nb">${total(o.lignes)}</b> ${badge(c, date)}</span><a href="#/saisie/${o.id}">Modifier celle-ci</a></div>`).join('')}
    <div><button type="button" class="btn" id="voir-historique" aria-expanded="false">Historique des commandes</button>${m && saisie.client ? ` <button type="button" class="btn" data-rappeler="${m.id}">Pas répondu</button>` : ''}</div></div>` : '';
}

async function basculerHistorique(b) {
  const zone = document.getElementById('historique'), nom = vue.querySelector('#commande [name=magasin]').value;
  if (zone.innerHTML) { zone.innerHTML = ''; b.setAttribute('aria-expanded', 'false'); return; }
  b.disabled = true;
  let liste;
  try { liste = await api('/api/historique?magasin=' + encodeURIComponent(nom)); } catch (e) { b.disabled = false; return dire(e.message, true); }
  b.disabled = false;
  if (!b.isConnected) return; // on a changé de magasin entre-temps
  b.setAttribute('aria-expanded', 'true');
  liste = liste.filter(o => o.id !== saisie.id);
  zone.innerHTML = `<section class="carte historique"><h2>Commandes précédentes</h2>${liste.length ? `<ul>${liste.map(o => `
    <li><div class="tete"><b>${enDate(o.jour, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</b><span class="nb">${total(o.lignes)}</span></div>
      <div class="ligne">${o.lignes.map(l => `<span class="article">${nomLigne(l)} <b>${enCaisses([l])}</b></span>`).join('')}</div>${note(o.note)}</li>`).join('')}</ul>`
    : '<p style="margin:0">Aucune commande précédente.</p>'}</section>`;
}

function nombre(t) {
  t = t.replace(/\s/g, '').replace(',', '.');
  return /^\d+(\.\d+)?$/.test(t) ? +t : NaN;
}

function lignesSaisies() {
  return [...vue.querySelectorAll('[data-produit]')].filter(i => i.value.trim()).map(i => {
    const caisse = +i.dataset.caisse || null, exact = i.value === i.defaultValue && i.dataset.exact;
    return {
      champ: i, produit: i.dataset.produit, unite: caisse ? 'kg' : 'pièces', kg_caisse: caisse,
      quantite: exact ? +exact : Math.round(nombre(i.value) * (caisse || 1) * 100) / 100,
    };
  });
}

function totalSaisie() {
  const valides = lignesSaisies().filter(l => l.quantite > 0), parChamp = new Map(valides.map(l => [l.champ, l]));
  vue.querySelectorAll('[data-produit]').forEach(i => {
    const l = parChamp.get(i);
    i.parentElement.classList.toggle('rempli', !!l);
    i.parentElement.querySelector('small b').textContent = l?.kg_caisse ? kg(l.quantite) + ' kg' : '';
  });
  vue.querySelectorAll('[data-taille]').forEach(b => {
    const n = enCaisses(valides.filter(l => l.champ.closest('[data-caisses]')?.dataset.caisses === b.dataset.taille));
    b.querySelector('small').textContent = n && '· ' + n;
  });
  document.getElementById('total').innerHTML = `<b>${enCaisses(valides) || '0 caisse'}</b> · <span class="nb">${kg(poids(valides))} kg</span>`;
}

const maintenant = () => new Date().toLocaleString('sv-SE').slice(0, 16).replace(' ', 'T');

async function enregistrer(f, suite) {
  const lignes = lignesSaisies(), champ = f.elements.magasin, nom = champ.value.trim().replace(/\s+/g, ' ');
  const fausse = lignes.find(l => !(l.quantite > 0));
  if (!nom) { champ.focus(); return dire('Indiquez le nom du magasin.', true); }
  if (fausse) { allerAu(fausse.champ); return dire(`Quantité incorrecte pour ${fausse.produit}.`, true); }
  if (!lignes.length) return dire('Saisissez au moins une quantité.', true);
  const date = f.elements.date.value, { id, retour, client } = saisie;
  if (!date) { f.elements.date.focus(); return dire('Indiquez la date de la commande.', true); }
  const boutons = f.querySelectorAll('.pied button');
  boutons.forEach(b => { b.disabled = true; });
  try {
    await modifier('/api/commandes' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', {
      date, magasin: nom, note: f.elements.note.value,
      lignes: lignes.map(({ produit, unite, quantite, kg_caisse }) => ({ produit, unite, quantite, kg_caisse })),
      ...(client && { appel: maintenant() }),
    });
  } catch (e) {
    boutons.forEach(b => { b.disabled = false; });
    if (e.commande_id && !id && confirm(e.message + '\n\nOuvrir cette commande pour la modifier ? La saisie en cours sera perdue.')) {
      if (e.livraison) jour = e.livraison;
      await charger(jour).catch(() => {});
      location.hash = '#/saisie/' + e.commande_id;
      return;
    }
    return dire(e.message, true);
  }
  if (!catalogue.magasins.includes(nom)) catalogue.magasins.push(nom);
  dire(`Commande de ${nom} enregistrée.`);
  if (!f.isConnected) return; // l'utilisateur a déjà quitté le formulaire
  const cible = suite ? '#/saisie' : retour;
  if (location.hash === cible) afficher(); else location.hash = cible;
}

// ---------- Téléchargement Excel ----------
const TABLEAUX = {
  varietes: ['Total par variété', 'Caisses et kilos de chaque variété'],
  magasins: ['Total par magasin', 'Ce que chaque magasin a commandé'],
  commandes: ['Commandes', 'Une ligne par commande, avec son poids'],
  detail: ['Détail complet', 'Une ligne par variété commandée, avec le magasin et les dates'],
  extras: ['Les + et retours', 'Les caisses en plus et les caisses rendues'],
  carnet: ['Liste des magasins', 'Jours d’appel, interlocuteur, téléphone, dernier appel et note'],
};
const FILTRES = { magasins: 'Magasins', varietes: 'Variétés' };
// Les choix restent en place tant que la page n'est pas rechargée.
const choixExport = {
  date: 'commande', du: '', au: '', feuilles: new Set(Object.keys(TABLEAUX)),
  magasins: new Set(), varietes: new Set(),
};
let listesExport = null;
const demandeExport = () => Object.fromEntries(Object.entries(choixExport).map(([k, v]) => [k, v instanceof Set ? [...v] : v]));

async function ouvrirExport() {
  const page = saisie = { export: true }; // la page ne se redessine pas toute seule
  vue.innerHTML = '<p class="doux">Chargement…</p>';
  try { listesExport = await api('/api/export/choix'); } catch (e) {
    if (saisie === page) vue.innerHTML = `<div class="carte vide"><p>${esc(e.message)}</p><a class="btn" href="#/">Retour</a></div>`;
    return;
  }
  if (saisie !== page) return; // on a déjà quitté la page
  const liste = k => listesExport[k].map(x => `<button type="button" class="puce" data-filtre="${k}" data-valeur-filtre="${esc(x)}" aria-pressed="${choixExport[k].has(x)}">${esc(x)}</button>`).join('');
  for (const k of Object.keys(FILTRES)) for (const x of choixExport[k]) if (!listesExport[k].includes(x)) choixExport[k].delete(x);
  vue.innerHTML = `
    <form id="export" novalidate>
      <div class="entete"><a class="btn" href="#/">‹ Retour</a><h1>Télécharger en Excel</h1></div>
      <section class="groupe"><h2>Période</h2>
        <div class="ligne" style="margin-bottom:12px"><button type="button" class="btn" data-periode="tout">Tout</button><button type="button" class="btn" data-periode="semaine">Cette semaine</button>
          <button type="button" class="btn" data-periode="mois">Ce mois</button><button type="button" class="btn" data-periode="annee">Cette année</button></div>
        <div class="champs"><label>Du<input type="date" name="du" value="${choixExport.du}"></label><label>Au<input type="date" name="au" value="${choixExport.au}"></label>
          <label>Selon<select name="date"><option value="commande">la date de commande</option><option value="livraison" ${choixExport.date === 'livraison' ? 'selected' : ''}>la date de livraison</option></select></label></div></section>
      <section class="groupe"><h2>Filtres</h2>${Object.entries(FILTRES).map(([k, titre]) => `
        <details class="variete"><summary><span>${titre}</span><b data-resume="${k}"></b></summary>
          <div class="choix-filtre">${listesExport[k].length ? `<div class="ligne">${liste(k)}</div><button type="button" class="btn" data-vider="${k}">Effacer ce filtre</button>` : '<p class="doux">Rien pour l’instant.</p>'}</div></details>`).join('')}</section>
      <section class="groupe"><h2>Tableaux à mettre dans le fichier</h2><div class="coches">${Object.entries(TABLEAUX).map(([k, [titre, aide]]) => `
        <label class="coche"><input type="checkbox" data-tableau="${k}" ${choixExport.feuilles.has(k) ? 'checked' : ''}><span>${titre}<small class="doux">${aide}</small></span></label>`).join('')}</div></section>
      <div class="pied"><div class="total" id="apercu" role="status"></div><button class="btn principal">Télécharger</button></div>
    </form>`;
  scrollTo(0, 0);
  apercuExport();
}

let demandeApercu = 0;
async function apercuExport() {
  for (const k of Object.keys(FILTRES)) vue.querySelector(`[data-resume=${k}]`).textContent = choixExport[k].size ? choixExport[k].size + ' sur ' + listesExport[k].length : 'Tout';
  const n = ++demandeApercu;
  let texte;
  try {
    const a = await api('/api/export', 'POST', { ...demandeExport(), apercu: true });
    texte = a.lignes || a.extras ? `<b>${pluriel(a.commandes, 'commande')}</b> · <span class="nb">${kg(a.kg)} kg</span>` : 'Aucune commande ne correspond.';
  } catch (e) { texte = `<span class="alerte">${esc(e.message)}</span>`; }
  const zone = document.getElementById('apercu');
  if (zone && n === demandeApercu) zone.innerHTML = texte;
}

async function telecharger(f) {
  if (!choixExport.feuilles.size) return dire('Choisissez au moins un tableau.', true);
  const b = f.querySelector('.principal');
  b.disabled = true; b.textContent = 'Préparation…';
  try {
    const r = await fetch('/api/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(demandeExport()) })
      .catch(() => { throw new Error('Pas de connexion : le fichier n’a pas été téléchargé.'); });
    if (r.status === 401) { location.href = '/connexion'; return; }
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erreur || 'Le fichier n’a pas pu être créé.');
    const url = URL.createObjectURL(await r.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: `livraisons-${aujourdhui()}.xlsx` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    dire('Fichier téléchargé.');
  } catch (e) { dire(e.message, true); }
  b.disabled = false; b.textContent = 'Télécharger';
}

function choisirPeriode(p) {
  const j = aujourdhui(), lundi = decaler(j, -rang(j)), [a, m] = j.split('-');
  const [du, au] = { tout: ['', ''], semaine: [lundi, decaler(lundi, 6)], mois: [`${a}-${m}-01`, local(new Date(+a, +m, 0, 12))], annee: [`${a}-01-01`, `${a}-12-31`] }[p];
  Object.assign(choixExport, { du, au });
  Object.assign(vue.querySelector('[name=du]'), { value: du });
  Object.assign(vue.querySelector('[name=au]'), { value: au });
  apercuExport();
}

// ---------- Navigation ----------
function afficher() {
  if (!donnees || glisse) return; // redessiner annulerait le geste en cours
  const [, page = '', n] = location.hash.split('/');
  saisie = null;
  rendu = moment();
  const defile = [...vue.querySelectorAll('[data-defile]')].map(x => [x.dataset.defile, x.scrollTop]);
  vue.className = page === 'magasins' || page === 'repartition' ? 'large' : '';
  if (page === 'export') return ouvrirExport();
  if (page === 'saisie') return ouvrirSaisie(+n || null);
  if (page === 'magasin') return ouvrirMagasin(+n || null);
  if (page === 'appel') {
    const m = donnees.magasins.find(x => x.id === +n);
    if (!m) { location.hash = '#/magasins'; return; }
    // Le magasin a peut-être déjà commandé aujourd'hui : on complète alors sa commande.
    return ouvrirSaisie(commandes().find(x => x.o.jour === aujourdhui() && !x.o.termine && memeNom(x.o.magasin, m.nom))?.o.id, m);
  }
  if (page === 'camion' && camion(+n)) { vue.innerHTML = vueCamion(+n); return; }
  const vues = { magasins: vueMagasins, repartition: vueRepartition, totaux: vueTotaux, chargement: vueChargement };
  vue.innerHTML = cadre(vues[page] ? page : '', (vues[page] || vueCommandes)());
  if (page === 'repartition' && carteOuverte) montrerCarte();
  // Redessiner ne doit pas faire remonter les listes.
  for (const [nom, haut] of defile) { const x = vue.querySelector(`[data-defile=${nom}]`); if (x) x.scrollTop = haut; }
}

// Lit la semaine d'un jour, une fois les envois en cours terminés.
async function charger(j) {
  let v, d;
  do {
    await file;
    v = version;
    d = await api('/api/livraisons/' + j);
  } while (v !== version);
  if (d.jours[jour]) recevoir(d);
}

async function changerJour(j) {
  const avant = jour;
  jour = j;
  if (!donnees.jours[j]) { // autre semaine : il faut la demander au serveur
    vue.inert = true;
    try { await charger(j); } catch (e) { jour = avant; dire(e.message, true); }
    vue.inert = false;
  }
  sessionStorage.setItem('jour', jour);
  if (!saisie) afficher();
}

async function agir(url, methode, corps) {
  try { await modifier(url, methode, corps); } catch (e) {
    // Rien n'a été enregistré : on remet l'état réel à l'écran.
    if (!enCours) donnees = JSON.parse(confirmees);
    dire(e.message, true);
    await actualiser().catch(() => {});
  }
  if (!saisie) afficher();
}

// Le changement s'affiche tout de suite, puis part au serveur. n = 0 : à répartir.
function placer(ids, date, n) {
  const liste = ids.map(trouver).filter(Boolean);
  const cochees = liste.filter(x => x.o.lignes.some(l => l.charge));
  if (cochees.length && !confirm(`Des produits de ${cochees[0].o.magasin} sont déjà cochés comme chargés. Les changer de camion les décochera. Continuer ?`)) return afficher();
  const cible = n ? camion(n, date).commandes : donnees.a_repartir;
  for (const { o, c } of liste) {
    const source = c ? c.commandes : donnees.a_repartir;
    if (source === cible) continue;
    source.splice(source.indexOf(o), 1);
    cible.push(o);
    o.lignes.forEach(l => { l.charge = false; });
    o.termine = false;
    [source, cible].forEach(l => l.forEach((x, i) => { x.position = i + 1; }));
  }
  choisies.clear();
  afficher();
  agir('/api/repartition', 'PUT', { ids: liste.map(x => x.o.id), jour: date || jour, camion: n });
}

vue.addEventListener('click', e => {
  const b = e.target.closest('button, a');
  if (!b) return;
  const d = b.dataset;
  if (d.jour) changerJour(d.jour);
  else if (d.vers) {
    if (choisies.size) placer([...choisies], jour, +d.vers);
    else dire(donnees.a_repartir.length ? 'Cochez d’abord une ou plusieurs commandes à gauche.' : 'Il n’y a plus de commande à répartir.');
  } else if (b.id === 'volet') {
    listeOuverte = !listeOuverte;
    afficher();
  } else if (b.id === 'vue-carte') {
    carteOuverte = !carteOuverte;
    afficher();
  } else if (b.id === 'annuler-choix') {
    choisies.clear();
    afficher();
  } else if (d.tri) {
    parJour = d.tri === 'jour';
    afficher();
  } else if (b.id === 'modifier-secteurs' || b.id === 'annuler-secteurs') {
    legendeEdition = b.id === 'modifier-secteurs';
    brouillon = null;
    afficher();
    if (legendeEdition) document.getElementById('texte-secteurs').focus();
  } else if (d.voirJour !== undefined) {
    jourVu = d.voirJour;
    afficher();
  } else if (d.jourAppel) {
    const m = donnees.magasins.find(x => x.id === +d.magasin), j = d.jourAppel;
    m.jours_appel = [...'12345'].filter(x => x === j ? !m.jours_appel.includes(j) : m.jours_appel.includes(x)).join('');
    afficher();
    agir('/api/magasins/' + m.id, 'PUT', { jours_appel: m.jours_appel });
  } else if (d.appele) {
    const m = donnees.magasins.find(x => x.id === +d.appele);
    m.dernier_appel = maintenant();
    m.rappel = null;
    afficher();
    agir('/api/magasins/' + m.id, 'PUT', { dernier_appel: m.dernier_appel, rappel: '' });
  } else if (d.rappeler) ouvrirRappel(+d.rappeler);
  else if (d.plusRappeler) noterRappel(+d.plusRappeler, '');
  else if (d.tout) {
    const charge = d.valeur === 'true';
    if (!charge && !confirm('Décocher tous les produits de ce magasin ?')) return;
    trouver(+d.tout).o.lignes.forEach(l => { l.charge = charge; });
    afficher();
    agir(`/api/commandes/${d.tout}/charge`, 'PUT', { charge });
  } else if (d.regle) {
    donnees.signalements = donnees.signalements.filter(s => s.id !== +d.regle);
    if (saisie) contact(); else afficher();
    agir(`/api/signalements/${d.regle}/regle`, 'PUT', {}).then(() => { // pas enregistré : la note revient
      if (vue.querySelector('#commande') && donnees.signalements.some(s => s.id === +d.regle)) contact();
    });
  } else if (d.enlever) {
    const { o } = trouver(+d.enlever);
    placer([o.id], '', 0);
    if (donnees.a_repartir.some(x => x.id === o.id)) dire(`${o.magasin} est de nouveau à répartir.`);
  } else if (d.limite) {
    const c = camion(+d.limite), t = prompt(`Limite de poids de ${nomCamion(c)}, en kg.\nElle servira pour tous les jours et ne pourra plus être changée.`, '');
    if (t === null) return;
    const v = t.replace(/kg/i, '').trim();
    if (!(nombre(v) > 0)) return dire('Indiquez un poids en kilos.', true);
    if (!confirm(`Fixer la limite de ${nomCamion(c)} à ${kg(nombre(v))} kg pour tous les jours ? Elle ne pourra plus être changée.`)) return;
    agir(`/api/camions/${jour}/${d.limite}`, 'PUT', { limite: nombre(v) });
  } else if (d.terminer || d.reprendre) {
    const n = d.terminer || d.reprendre;
    b.disabled = true;
    agir(`/api/camions/${d.date || jour}/${n}/termine`, 'PUT', { termine: !!d.terminer });
    if (d.terminer && location.hash.startsWith('#/camion/')) location.hash = '#/chargement';
  } else if (d.rouvrir) {
    b.disabled = true;
    agir(`/api/commandes/${d.rouvrir}/rouvrir`, 'PUT', {});
  } else if (d.periode) choisirPeriode(d.periode);
  else if (d.filtre) {
    const s = choixExport[d.filtre], x = d.valeurFiltre;
    if (!s.delete(x)) s.add(x);
    b.setAttribute('aria-pressed', s.has(x));
    apercuExport();
  } else if (d.vider) {
    choixExport[d.vider].clear();
    vue.querySelectorAll(`[data-filtre=${d.vider}]`).forEach(x => x.setAttribute('aria-pressed', 'false'));
    apercuExport();
  } else if (d.detail) {
    if (!detailles.delete(+d.detail)) detailles.add(+d.detail);
    afficher();
  } else if (d.note) {
    const { o } = trouver(+d.note), t = prompt(`Note pour la commande de ${o.magasin}`, o.note);
    if (t !== null) agir(`/api/commandes/${o.id}/note`, 'PUT', { note: t });
  } else if (d.supprimerMagasin) {
    const m = donnees.magasins.find(x => x.id === +d.supprimerMagasin);
    if (!confirm(`Retirer ${m.nom} de la liste des magasins ? Ses commandes sont conservées.`)) return;
    location.hash = '#/magasins';
    agir('/api/magasins/' + m.id, 'DELETE');
  } else if (d.imprimer) {
    imprimerFeuille(+d.imprimer);
  } else if (d.extra) reglerExtra(+d.camion, d.extra, d.produitExtra, +d.caisses);
  else if (d.taille) choisirTaille(d.taille);
  else if (b.id === 'voir-historique') basculerHistorique(b);
  else if (d.compter) {
    const { o } = trouver(+d.compter);
    choixTotaux.set(o.id, !comptee(o));
    afficher();
  } else if (d.tous) {
    commandes().forEach(x => choixTotaux.set(x.o.id, d.tous === '1'));
    afficher();
  } else if ('groupe' in d) {
    const l = commandes().filter(x => x.date === d.groupe), tous = l.every(x => comptee(x.o));
    l.forEach(x => choixTotaux.set(x.o.id, !tous));
    afficher();
  } else if (d.nommer) {
    const nom = prompt(`Nouveau nom du camion, à partir du ${enDate(jour, { weekday: 'long', day: 'numeric', month: 'long' })}`, nomCamion(camion(+d.nommer)));
    if (nom !== null) agir(`/api/camions/${jour}/${d.nommer}`, 'PUT', { nom });
  } else if (d.supprimer) {
    const { o } = trouver(+d.supprimer);
    if (confirm(`Supprimer la commande de ${o.magasin} (${total(o.lignes)}) ?`)) agir('/api/commandes/' + o.id, 'DELETE');
  } else if (b.id === 'ajout-camion') {
    b.disabled = true;
    agir('/api/camions/' + jour, 'POST');
  } else if (d.retirer) {
    b.disabled = true;
    agir(`/api/camions/${jour}/${d.retirer}`, 'DELETE');
  } else if (b.id === 'autre-ajout') {
    const i = document.getElementById('autre-nom'), nom = i.value.trim().replace(/\s+/g, ' ');
    if (!nom) return i.focus();
    const caisse = document.getElementById('autre-caisse').value, grande = +caisse === GRANDE;
    const pareils = [...vue.querySelectorAll('[data-produit]')].filter(x => x.dataset.produit.toLowerCase() === nom.toLowerCase());
    // Déjà dans la page avec cette taille de caisse, ou variété de la liste : on y va au lieu de l'ajouter deux fois.
    let champ = pareils.find(x => (+x.dataset.caisse === GRANDE) === grande) || pareils.find(x => !x.closest('#autres'));
    if (!champ) {
      const autres = document.getElementById('autres');
      autres.insertAdjacentHTML('beforeend', champProduit({ nom, kg_caisse: +caisse || null, quantite: '' }));
      champ = autres.lastElementChild.querySelector('input');
    }
    i.value = '';
    allerAu(champ);
  }
});

vue.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.tableau) {
    if (t.checked) choixExport.feuilles.add(t.dataset.tableau); else choixExport.feuilles.delete(t.dataset.tableau);
  } else if (t.form?.id === 'export') {
    choixExport[t.name] = t.value;
    apercuExport();
  } else if (t.dataset.choisir) {
    if (t.checked) choisies.add(+t.dataset.choisir); else choisies.delete(+t.dataset.choisir);
    afficher();
  } else if (t.dataset.ligne) {
    const charge = t.checked;
    commandes().flatMap(x => x.o.lignes).find(l => l.id === +t.dataset.ligne).charge = charge;
    afficher();
    agir(`/api/lignes/${t.dataset.ligne}/charge`, 'PUT', { charge });
  } else if (t.dataset.deplacer) {
    const [date, n] = t.value.split('|');
    placer([+t.dataset.deplacer], date, +n);
  }
});

// À la souris, on peut aussi glisser une commande sur un camion.
const survoler = tuile => vue.querySelectorAll('[data-vers]').forEach(x => x.classList.toggle('survol', x === tuile));
vue.addEventListener('dragstart', e => {
  const l = e.target.closest?.('[data-glisser]');
  if (!l) return;
  const id = +l.dataset.glisser;
  if (!choisies.has(id)) { choisies.clear(); choisies.add(id); }
  e.dataTransfer.setData('text/plain', '');
  e.dataTransfer.effectAllowed = 'move';
  glisse = true;
});
vue.addEventListener('dragover', e => {
  if (!glisse) return;
  const tuile = e.target.closest('[data-vers]');
  if (tuile) e.preventDefault();
  survoler(tuile);
});
vue.addEventListener('drop', e => {
  const tuile = glisse && e.target.closest('[data-vers]');
  if (!tuile) return;
  e.preventDefault();
  glisse = false;
  placer([...choisies], jour, +tuile.dataset.vers);
});
addEventListener('dragend', () => {
  if (!glisse) return; // déjà déposée sur un camion
  glisse = false;
  afficher();
});

vue.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.produit) totalSaisie();
  else if (t.name === 'magasin') contact();
  else if (t.id === 'filtre') {
    filtre = t.value.trim();
    filtrerCarnet();
  } else if (t.id === 'texte-secteurs') brouillon = t.value;
  else if (t.id === 'cherche-attente') {
    chercheAttente = t.value.trim();
    filtrerAttente();
  }
});

// Entrée passe au champ suivant au lieu d'envoyer une commande incomplète.
vue.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.target.tagName !== 'INPUT' || !e.target.closest('#commande')) return;
  e.preventDefault();
  if (e.target.id === 'autre-nom') return document.getElementById('autre-ajout').click();
  const champs = [...vue.querySelectorAll('[name=magasin],[data-produit]')].filter(x => !x.closest('[hidden]'));
  champs[champs.indexOf(e.target) + 1]?.focus();
});

vue.addEventListener('submit', e => {
  e.preventDefault();
  const suite = e.submitter?.name === 'suite';
  if (e.target.id === 'export') telecharger(e.target);
  else if (e.target.id === 'form-secteurs') enregistrerSecteurs(e.target);
  else if (e.target.matches('.extra')) ajouterExtra(e.target);
  else if (e.target.id === 'magasin') enregistrerMagasin(e.target, suite); else enregistrer(e.target, suite);
});

addEventListener('hashchange', () => { afficher(); scrollTo(0, 0); });

// Les autres tablettes voient les changements en quelques secondes.
setInterval(() => {
  const ecrit = document.activeElement?.matches('#filtre, #cherche-attente, #texte-secteurs, .extra input, select');
  if (donnees && !document.hidden && !enCours && !saisie && !ecrit && !glisse) actualiser().catch(() => {});
}, 5000);
document.addEventListener('visibilitychange', () => {
  if (donnees && !document.hidden && !saisie) actualiser().catch(() => {});
});

(async () => {
  try {
    const [c, d] = await Promise.all([api('/api/catalogue'), api('/api/livraisons/' + jour)]);
    catalogue = c;
    recevoir(d);
    afficher();
  } catch (e) {
    vue.innerHTML = `<div class="carte vide"><p>${esc(e.message)}</p><button class="btn" onclick="location.reload()">Réessayer</button></div>`;
  }
})();
