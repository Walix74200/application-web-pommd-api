'use strict';
// Page Circuit (administrateur) : adresse des magasins, meilleur ordre de livraison, heures prévues,
// livreur et heure de départ de chaque camion, et carte de toutes les tournées.

const ouvre = j => rang(j) > 4 ? decaler(j, 7 - rang(j)) : j; // le week-end renvoie au lundi suivant
let jour = sessionStorage.getItem('jour') || ouvre(aujourdhui());
let choix = sessionStorage.getItem('circuit') || 'tous'; // « tous », « reglages » ou le numéro d'un camion
let donnees = null, confirmees = '';
let version = 0, enCours = 0, file = Promise.resolve();
let codeMontre = null; // { nom, code } : un code de livreur à noter, affiché une seule fois
let glisse = null;     // id du magasin qu'on fait glisser dans la liste

const haut = document.getElementById('haut'), panneau = document.getElementById('panneau');
const carte = creerCarte('carte'), calque = L.layerGroup().addTo(carte);
let cadre = ''; // ce que la carte montre : on ne recadre que si ça change

const camion = n => donnees.camions.find(c => c.numero === +n);
const remplis = () => donnees.camions.filter(c => c.commandes.length);
const places = t => t.commandes.filter(o => o.lieu && o.lieu.lat !== null);
const sansAdresse = t => t.commandes.filter(o => !o.lieu || o.lieu.lat === null);
const nomLivreur = id => donnees.livreurs.find(l => l.id === id)?.nom;
const reglages = () => ({ arret: donnees.arret, marge: donnees.marge });
const plan = t => horaires({ ...t, date: donnees.date }, reglages());
const charge = t => t.commandes.some(o => o.lignes.some(l => l.charge));

// ---------- Échanges ----------
function recevoir(d) { donnees = d; confirmees = JSON.stringify(d); }

function modifier(url, methode, corps) {
  version++; enCours++;
  const lien = url + (url.includes('?') ? '&' : '?') + 'jour=' + jour;
  const envoi = file.then(() => api(lien, methode, corps));
  file = envoi.catch(() => {});
  return envoi.then(d => {
    if (d.date !== jour) return d;
    if (enCours === 1) recevoir(d); else confirmees = JSON.stringify(d);
    return d;
  }).finally(() => { enCours--; version++; });
}

async function agir(url, methode, corps) {
  let d;
  try { d = await modifier(url, methode, corps); } catch (e) {
    if (!enCours) donnees = JSON.parse(confirmees);
    if (e.statut !== 409 || !url.endsWith('/trajet')) dire(e.message, true);
    await actualiser(true).catch(() => {});
  }
  afficher();
  return d;
}

async function actualiser(force) {
  const v = version, j = jour;
  const d = await api('/api/circuit/' + j);
  if (v !== version || enCours || j !== jour) return;
  const change = JSON.stringify(d) !== confirmees;
  recevoir(d);
  if (change && !force) afficher();
}

// ---------- Itinéraires à calculer ----------
const enCalcul = new Set();
let attente = null;
function calculerManquants() {
  clearTimeout(attente);
  // On attend que les clics s'arrêtent avant de demander un trajet.
  attente = setTimeout(async () => {
    for (const t of donnees.camions) {
      if (!t.cle || t.trajet || enCalcul.has(t.cle)) continue;
      enCalcul.add(t.cle);
      try {
        const trajet = await calculerTrajet(t.cle);
        if (camion(t.numero)?.cle === trajet.cle) await agir(`/api/circuit/${jour}/${t.numero}/trajet`, 'PUT', trajet);
      } catch (e) { dire(e.message, true); } finally { enCalcul.delete(t.cle); }
    }
  }, 700);
}

// ---------- Affichage ----------
function afficher() {
  if (!donnees) return;
  if (!['tous', 'reglages', 'historique'].includes(choix) && !camion(choix)?.commandes.length) choix = 'tous';
  sessionStorage.setItem('circuit', choix);
  haut.innerHTML = enTete();
  const defile = panneau.scrollTop;
  panneau.innerHTML = choix === 'reglages' ? vueReglages() : choix === 'historique' ? vueHistorique()
    : choix === 'tous' ? vueTous() : vueCamion(camion(choix));
  panneau.scrollTop = defile;
  dessiner();
  calculerManquants();
}

function enTete() {
  const j = Object.keys(donnees.semaine), actuel = ouvre(aujourdhui());
  const affiches = j.filter((x, i) => i < 5 || donnees.semaine[x]);
  return `
    <div class="semaine">
      <div class="ligne"><button class="btn carre" data-jour="${decaler(jour, -7)}" aria-label="Semaine précédente">‹</button>
        <strong>Semaine du ${enDate(j[0], { day: 'numeric', month: 'long' })} au ${enDate(j[4], { day: 'numeric', month: 'long' })}</strong>
        <button class="btn carre" data-jour="${decaler(jour, 7)}" aria-label="Semaine suivante">›</button>
        ${jour !== actuel ? `<button class="btn" data-jour="${actuel}">Aujourd’hui</button>` : ''}</div>
      <div class="jours">${affiches.map(x => `
        <button class="btn" data-jour="${x}" aria-pressed="${x === jour}"><b>${JOURS[rang(x)]}</b><small>${enDate(x, { day: 'numeric', month: 'short' })} · ${pluriel(donnees.semaine[x], 'magasin')}</small></button>`).join('')}</div>
    </div>
    <div class="choix-camions">
      <button class="btn" data-voir="tous" aria-pressed="${choix === 'tous'}">Tous les camions</button>
      ${remplis().map(t => `<button class="btn camion-choix" style="--c:${teinte(t)}" data-voir="${t.numero}" aria-pressed="${choix === String(t.numero)}">${esc(nomCamion(t))} <small>· ${t.commandes.length}</small></button>`).join('')}
      <button class="btn" data-voir="historique" aria-pressed="${choix === 'historique'}">Historique</button>
      <button class="btn" data-voir="reglages" aria-pressed="${choix === 'reglages'}">Réglages et livreurs</button>
    </div>`;
}

// ---------- Historique des tournées ----------
// Chaque livraison marquée « livré » est notée telle quelle : on peut la retrouver et la télécharger.
const histo = { du: decaler(aujourdhui(), -30), au: aujourdhui(), liste: null, erreur: '', ouverts: new Set() };
async function chargerHistorique() {
  try {
    histo.liste = (await api(`/api/tournees/historique?du=${histo.du}&au=${histo.au}`)).tournees;
    histo.erreur = '';
  } catch (e) { histo.erreur = e.message; }
  if (choix === 'historique') afficher();
}
const hh = h => h ? heure(enMinutes(h)) : '–';
const ecartTexte = m => m === null || m === undefined ? '' : Math.abs(m) < 5 ? '<span class="a-l-heure">à l’heure</span>'
  : m > 0 ? `<span class="en-retard">+${duree(m * 60)}</span>` : `<span class="en-avance">−${duree(-m * 60)}</span>`;
function vueHistorique() {
  const l = histo.liste;
  return `
    <form id="periode-histo" class="ligne champs-histo" novalidate>
      <label>Du<input type="date" name="du" value="${histo.du}" max="${aujourdhui()}"></label>
      <label>Au<input type="date" name="au" value="${histo.au}" max="${aujourdhui()}"></label>
      <button class="btn">Afficher</button>
    </form>
    <p class="doux">Chaque magasin marqué « Livré » par un livreur est gardé ici. L’heure où il appuie sur « Livré » est l’heure d’arrivée, comparée à l’heure d’arrivée prévue. Rien ne change même si le magasin ou la tournée changent ensuite. « Imprimer la feuille » sort la tournée d’un camion sur une page ; pour la garder en PDF, choisissez « Enregistrer au format PDF » comme imprimante.</p>
    ${histo.erreur ? `<p class="alerte">${esc(histo.erreur)}</p>` : !l ? '<p class="doux">Chargement…</p>'
      : !l.length ? '<div class="carte vide"><p>Aucune livraison notée sur cette période.</p></div>'
      : l.map(t => {
        const cle = t.date + '|' + t.numero, ouvert = histo.ouverts.has(cle);
        return `
      <section class="carte histo">
        <div class="tete"><h2>${enDate(t.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</h2><b>${esc(t.camion)}</b></div>
        <p>${t.livreur ? 'Livreur : <b>' + esc(t.livreur) + '</b> · ' : ''}${pluriel(t.livres, 'magasin')} livré${t.livres > 1 ? 's' : ''} · <span class="nb">${t.caisses} caisses</span></p>
        <p>Départ ${hh(t.depart)} · première arrivée ${hh(t.premiere)} · dernière arrivée ${hh(t.derniere)}${t.duree !== null ? ` · <b>${duree(t.duree * 60)}</b> depuis le départ` : ''}</p>
        <p>${t.km !== null ? `<span class="nb">${km(t.km * 1000)}</span> de tournée` : ''}${t.retour_prevu ? ` · retour prévu ${hh(t.retour_prevu)}` : ''}${t.ecart !== null ? ` · écart moyen ${ecartTexte(t.ecart)}` : ''}</p>
        <div class="ligne"><button class="btn principal" data-imprimer-histo="${cle}">Imprimer la feuille</button>
          <button class="btn" data-histo="${cle}" aria-expanded="${ouvert}">${ouvert ? 'Masquer le détail' : 'Voir le détail'}</button></div>
        ${ouvert ? `<ol class="histo-arrets">${t.arrets.map(a => `
          <li><span class="num">${a.position}</span><div><b>${esc(a.magasin)}</b><small>${esc(a.adresse || '')}</small>
            <small>Arrivée à <b>${hh(a.livre)}</b>${a.prevu ? ` · prévue à ${hh(a.prevu)} ${ecartTexte(enMinutes(a.livre) - enMinutes(a.prevu))}` : ''} · <span class="nb">${a.caisses} caisses</span>${a.km !== null ? ` · ${km(a.km * 1000)} depuis l’arrêt précédent` : ''}</small></div></li>`).join('')}</ol>` : ''}
      </section>`; }).join('')}`;
}

// Feuille d'une tournée faite, sur le modèle de la feuille papier du camion.
function feuilleHistorique(t) {
  const rangs = Math.max(15, t.arrets.length), kgs = x => x ? kg(x) : '';
  const article = e => `<li>${e.caisses === null ? '' : kg(e.caisses) + ' '}${esc(e.produit)}</li>`;
  const ecart = a => a.prevu ? enMinutes(a.livre) - enMinutes(a.prevu) : null;
  const signe = m => m === null ? '' : m === 0 ? 'à l’heure' : (m > 0 ? '+' : '−') + duree(Math.abs(m) * 60);
  const infos = [
    ['Départ', hh(t.depart)], ['1re arrivée', hh(t.premiere)], ['Dernière arrivée', hh(t.derniere)],
    ['Durée', t.duree !== null ? duree(t.duree * 60) : '–'], ['Km', t.km !== null ? kg(t.km) : '–'], ['Retour prévu', hh(t.retour_prevu)],
  ];
  return `
    <div class="f-tete"><div>JOUR : <b>${JOURS[rang(t.date)]} ${enDate(t.date, { day: '2-digit', month: '2-digit', year: 'numeric' })}</b></div>
      <div>LIVREUR : <b>${esc(t.livreur || '')}</b></div><div>CAMION : <b>${esc(t.camion)}</b></div></div>
    <table class="f-infos"><tr>${infos.map(([n]) => `<th>${n}</th>`).join('')}</tr><tr>${infos.map(([, v]) => `<td>${v}</td>`).join('')}</tr></table>
    <table class="f-histo" style="--h:${Math.min(11.6, 168 / rangs)}mm">
      <thead><tr><th>N°</th><th>NOM DU MAGASIN</th><th>KG</th><th>ARRIVÉE</th><th>PRÉVUE</th><th>SIGNATURE</th><th>COMMENTAIRES</th></tr></thead>
      <tbody>${Array.from({ length: rangs }, (_, i) => {
        const a = t.arrets[i];
        return a ? `<tr><th>${a.position}</th><td>${esc(a.magasin)}</td><td>${kgs(a.kg)}</td><td><b>${hh(a.livre)}</b></td>
          <td>${a.prevu ? hh(a.prevu) : ''}<small>${signe(ecart(a))}</small></td><td></td><td></td></tr>`
          : `<tr><th>${i + 1}</th><td></td><td></td><td></td><td></td><td></td><td></td></tr>`; }).join('')}
        <tr class="f-total"><th colspan="2">TOTAL · ${pluriel(t.livres, 'magasin')}</th><td>${kgs(t.kg)}</td><td class="f-vide" colspan="4">${t.caisses} caisses${t.ecart !== null ? ` · écart moyen ${signe(t.ecart)}` : ''}</td></tr></tbody></table>
    <table class="f-extras"><thead><tr><th>les +</th><th>retours:</th></tr></thead>
      <tbody><tr><td><ul>${t.extras.filter(e => e.sorte === 'plus').map(article).join('')}</ul></td><td><ul>${t.extras.filter(e => e.sorte === 'retour').map(article).join('')}</ul></td></tr></tbody></table>`;
}

// Poids de tout le camion, à côté du nombre de magasins.
function poidsEtMagasins(t) {
  const somme = enKg => t.commandes.reduce((s, o) => o.lignes.reduce((x, l) => (l.unite === 'kg') === enKg ? x + l.quantite : x, s), 0), pieces = somme(false);
  return `<span class="charge-totale"><b class="nb">${kg(somme(true))} kg${pieces ? ` + ${kg(pieces)} pièces` : ''}</b> / <span class="nb">${pluriel(t.commandes.length, 'magasin')}</span></span>`;
}

const alerteDepot = () => donnees.depot ? '' : `<div class="carte attente-carte"><p><b>Indiquez d’abord le point de départ des camions</b> (votre entrepôt) : tous les trajets partent de là et y reviennent.</p><button class="btn principal" data-depot="1">Indiquer l’adresse</button></div>`;

// Où en est le livreur : magasins livrés, dernier livré, prochain arrêt et avance ou retard sur l'heure prévue.
const hm = texte => heure(enMinutes(texte.slice(11)));
function avancement(t) {
  const n = t.commandes.length, faits = t.commandes.filter(o => o.livre_a);
  if (!n) return '';
  const barre = `<div class="barre" role="progressbar" aria-valuemin="0" aria-valuemax="${n}" aria-valuenow="${faits.length}" aria-label="Magasins livrés"><i style="width:${faits.length / n * 100}%"></i></div>`;
  if (faits.length === n) {
    const dernier = faits.reduce((a, o) => o.livre_a > a.livre_a ? o : a);
    return `<div class="suivi fini">${barre}<p><b>Tournée terminée</b> · ${n} / ${n} livrés · dernier à ${hm(dernier.livre_a)}</p></div>`;
  }
  if (!faits.length) {
    return `<div class="suivi">${barre}<p>${donnees.date === aujourdhui() ? '<b>Pas encore commencé</b> · 0' : '0'} / ${n} livré</p></div>`;
  }
  const dernier = faits.reduce((a, o) => o.livre_a > a.livre_a ? o : a);
  const reel = plan(t), prevu = plan({ ...t, commandes: t.commandes.map(o => ({ ...o, livre_a: null })) });
  const i = t.commandes.indexOf(dernier), k = t.commandes.findIndex(o => !o.livre_a), prochain = t.commandes[k];
  // Écart : heure où le dernier magasin a été marqué livré, comparée à l'heure où il devait être fini.
  const ecart = prevu?.arrets[i] ? Math.round(enMinutes(dernier.livre_a.slice(11)) - prevu.arrets[i].depart) : null;
  const etat = ecart === null ? '' : Math.abs(ecart) < 10 ? ' <span class="a-l-heure">à l’heure</span>'
    : ecart > 0 ? ` <span class="en-retard">${duree(ecart * 60)} de retard</span>` : ` <span class="en-avance">${duree(-ecart * 60)} d’avance</span>`;
  return `<div class="suivi en-route">${barre}
    <p><b>${faits.length} / ${n} livrés</b>${etat}</p>
    <p>Dernier : ${esc(dernier.magasin)} à ${hm(dernier.livre_a)}</p>
    <p>Prochain : <b>${esc(prochain.magasin)}</b>${reel?.arrets[k] ? `, arrivée vers ${heure(reel.arrets[k].arrivee)}` : ''}</p></div>`;
}

function resume(t) {
  const h = plan(t);
  if (!h) return t.depart ? (sansAdresse(t).length === t.commandes.length ? '' : '<span class="doux">Calcul de l’itinéraire…</span>') : '<span class="doux">Heure de départ à indiquer</span>';
  return `Départ <b>${heure(enMinutes(t.depart))}</b> · retour vers <b>${heure(h.retour)}</b> · <span class="nb">${km(h.distance)}</span>`;
}

function vueTous() {
  const liste = remplis();
  return `${alerteDepot()}
    ${liste.length ? liste.map(t => `
      <section class="carte bande tournee-carte" style="--c:${teinte(t)}">
        <div class="tete"><h2>${esc(nomCamion(t))}</h2>${poidsEtMagasins(t)}</div>
        <p>${t.livreur ? 'Livreur : <b>' + esc(nomLivreur(t.livreur) || '?') + '</b>' : '<span class="alerte">Aucun livreur</span>'}</p>
        <p>${resume(t)}</p>
        ${avancement(t)}
        ${sansAdresse(t).length ? `<p class="alerte">${pluriel(sansAdresse(t).length, 'magasin')} sans adresse</p>` : ''}
        <button class="btn principal" data-voir="${t.numero}">Voir et modifier la tournée</button>
      </section>`).join('')
      : `<div class="carte vide"><p>Aucun camion n’a de magasin le ${enDate(jour, { weekday: 'long', day: 'numeric', month: 'long' })}.</p><a class="btn principal" href="/livraison#/repartition">Répartir les commandes</a></div>`}`;
}

function vueCamion(t) {
  const h = plan(t), sans = sansAdresse(t), n = t.commandes.length;
  return `${alerteDepot()}
    <div class="tete" style="margin-bottom:12px"><h2 style="color:${teinte(t)}">${esc(nomCamion(t))}</h2>${poidsEtMagasins(t)}</div>
    <div class="champs">
      <label>Livreur<select data-livreur="${t.numero}">
        <option value="0">Aucun</option>${donnees.livreurs.map(l => `<option value="${l.id}" ${l.id === t.livreur ? 'selected' : ''}>${esc(l.nom)}</option>`).join('')}</select></label>
      <label>Heure de départ<input type="time" data-depart="${t.numero}" value="${t.depart || ''}"></label>
    </div>
    ${donnees.livreurs.length ? '' : '<p class="doux">Ajoutez les livreurs dans « Réglages et livreurs ».</p>'}
    <p class="doux">Le livreur et l’heure de départ sont repris les jours suivants pour ce camion, tant que vous ne les changez pas.</p>
    <button class="btn principal large-btn" data-optimiser="${t.numero}" ${donnees.depot && places(t).length > 1 ? '' : 'disabled'}>Calculer le meilleur ordre</button>
    <p class="somme">${resume(t)}${h ? ` · <span class="nb">${duree(h.arrets.reduce((s, a) => s + (a ? a.route : 0), 0) + h.routeRetour)}</span> de route` : ''}</p>
    ${sans.length ? `<p class="alerte">${pluriel(sans.length, 'magasin')} sans adresse : ${sans.length > 1 ? 'ils ne sont' : 'il n’est'} pas sur la carte et n’${sans.length > 1 ? 'ont' : 'a'} pas d’heure prévue.</p>` : ''}
    <p class="doux">Glissez un magasin, utilisez les flèches ou appuyez sur son numéro pour changer l’ordre. « Fixé » garde le magasin à sa place quand on recalcule.</p>
    <ol class="arrets">${t.commandes.map((o, i) => {
      const a = h?.arrets[i], l = o.lieu;
      return `
      <li class="arret ${l && l.lat !== null ? '' : 'sans'} ${o.livre_a ? 'livre' : ''}" draggable="true" data-arret="${o.id}">
        <button class="num" style="background:${teinte(t)}" data-place="${o.id}" aria-label="Changer la place de ${esc(o.magasin)}">${o.position}</button>
        <div class="corps"><b>${esc(o.magasin)}</b>
          <small>${l && l.lat !== null ? esc(l.adresse || 'Position placée sur la carte') : '<span class="alerte">Adresse manquante</span>'}</small>
          ${a ? `<small><span class="heure">Arrivée ${heure(a.arrivee)}</span> · ${duree(a.route)} de route · ${km(a.distance)}${l.arret !== null ? ` · ${l.arret} min sur place` : ''}</small>` : ''}
          ${o.livre_a ? `<small class="prise">Livré à ${heure(enMinutes(o.livre_a.slice(11)))}</small>` : ''}</div>
        <div class="gestes">
          <button class="btn carre" data-monter="${o.id}" ${i ? '' : 'disabled'} aria-label="Livrer ${esc(o.magasin)} plus tôt">↑</button>
          <button class="btn carre" data-descendre="${o.id}" ${i < n - 1 ? '' : 'disabled'} aria-label="Livrer ${esc(o.magasin)} plus tard">↓</button>
          <button class="btn petit" data-fixer="${o.id}" aria-pressed="${o.fixe}">${o.fixe ? 'Fixé' : 'Fixer'}</button>
          <button class="btn petit" data-adresse="${esc(o.magasin)}">Adresse</button></div>
      </li>`; }).join('')}</ol>
    ${h ? `<p class="somme">Retour au dépôt vers <b>${heure(h.retour)}</b> <span class="doux">(${duree(h.routeRetour)} de route)</span></p>` : ''}`;
}

function vueReglages() {
  const mags = donnees.magasins, manquent = mags.filter(m => m.lat === null);
  return `
    <section class="carte reglage">
      <h2>Point de départ des camions</h2>
      <p>${donnees.depot ? esc(donnees.depot.adresse || 'Position placée sur la carte') : '<span class="alerte">Pas encore indiqué</span>'}</p>
      <button class="btn" data-depot="1">${donnees.depot ? 'Changer l’adresse' : 'Indiquer l’adresse'}</button>
    </section>
    <section class="carte reglage">
      <h2>Livreurs</h2>
      ${codeMontre ? `<div class="code-montre" role="alert"><p>Code de <b>${esc(codeMontre.nom)}</b> : <b class="code">${esc(codeMontre.code)}</b></p>
        <p>Notez-le et donnez-le à ${esc(codeMontre.nom)} : il ne sera plus affiché. Avec ce code, ${esc(codeMontre.nom)} ouvre le site et voit seulement ses tournées.</p>
        <button class="btn" data-cacher-code="1">J’ai noté le code</button></div>` : ''}
      ${donnees.livreurs.length ? `<ul class="livreurs">${donnees.livreurs.map(l => `
        <li><b>${esc(l.nom)}</b><span class="ligne"><button class="btn petit" data-renommer="${l.id}">Renommer</button><button class="btn petit" data-code="${l.id}">Nouveau code</button><button class="btn petit danger" data-supprimer="${l.id}">Supprimer</button></span></li>`).join('')}</ul>`
        : '<p class="doux">Aucun livreur pour l’instant.</p>'}
      <form id="nouveau-livreur" class="ligne" novalidate autocomplete="off">
        <input name="nom" maxlength="60" placeholder="Nom du livreur" aria-label="Nom du livreur" style="flex:1 1 160px;width:auto">
        <input name="code" maxlength="40" placeholder="Code (vide : 6 chiffres)" aria-label="Code d’accès du livreur" style="flex:1 1 160px;width:auto" autocomplete="off">
        <button class="btn principal">Ajouter</button></form>
      <p class="doux">Chaque livreur a son propre code. Choisissez ensuite son camion dans la tournée.</p>
    </section>
    <section class="carte reglage">
      <h2>Calcul des heures</h2>
      <form id="temps" class="champs" novalidate>
        <label>Temps passé dans chaque magasin (minutes)<input name="arret" inputmode="numeric" value="${donnees.arret}"></label>
        <label>Marge ajoutée aux temps de route (%)<input name="marge" inputmode="numeric" value="${donnees.marge}"></label>
        <button class="btn principal">Enregistrer</button></form>

    </section>
    <section class="carte reglage">
      <h2>Adresses des magasins</h2>
      <p>${manquent.length ? `<span class="alerte">${pluriel(manquent.length, 'magasin')} sans adresse</span>` : mags.length ? 'Tous les magasins ont une adresse.' : 'Aucun magasin dans la liste.'}</p>
      <ul class="livreurs">${[...manquent, ...mags.filter(m => m.lat !== null)].map(m => `
        <li><span><b>${esc(m.nom)}</b><small class="doux" style="display:block">${m.lat !== null ? esc(m.adresse || 'Position placée sur la carte') + (m.arret !== null ? ` · ${m.arret} min sur place` : '') : 'Adresse manquante'}</small></span>
          <button class="btn petit" data-adresse="${esc(m.nom)}">${m.lat !== null ? 'Modifier' : 'Ajouter'}</button></li>`).join('')}</ul>
    </section>`;
}

// ---------- Carte ----------
function dessiner() {
  calque.clearLayers();
  const points = [];
  const seul = /^\d+$/.test(choix) ? camion(choix) : null;
  for (const t of remplis()) {
    if (seul && t !== seul) continue;
    points.push(...dessinerTournee(calque, t, teinte(t), {
      epais: !!seul,
      clic: o => { choix = String(t.numero); afficher(); montrer(o.id); },
    }));
  }
  if (donnees.depot) {
    L.marker([donnees.depot.lat, donnees.depot.lng], { icon: DEPOT(), zIndexOffset: 1000 }).bindTooltip('Départ : ' + esc(donnees.depot.adresse || 'dépôt')).addTo(calque);
    points.push([donnees.depot.lat, donnees.depot.lng]);
  }
  const cle = jour + '|' + choix + '|' + points.length;
  if (points.length && cle !== cadre) {
    cadre = cle;
    carte.invalidateSize();
    carte.fitBounds(points, { padding: [30, 30], maxZoom: 14 });
  }
}

function montrer(id) {
  const li = panneau.querySelector(`[data-arret="${id}"]`);
  if (!li) return;
  li.scrollIntoView({ block: 'center', behavior: 'smooth' });
  li.classList.add('eclaire');
  setTimeout(() => li.classList.remove('eclaire'), 1600);
}

// ---------- Changer l'ordre ----------
function changerOrdre(t, ids, message) {
  if (charge(t) && !sessionStorage.getItem('averti-' + jour + t.numero)) {
    if (!confirm(`${nomCamion(t)} est déjà en partie chargé dans l’ordre actuel. Changer l’ordre de livraison changera aussi l’ordre de chargement. Continuer ?`)) return false;
    sessionStorage.setItem('averti-' + jour + t.numero, '1');
  }
  const parId = new Map(t.commandes.map(o => [o.id, o]));
  t.commandes = ids.map((id, i) => Object.assign(parId.get(id), { position: i + 1 }));
  t.trajet = null; // le tracé est à refaire
  afficher();
  agir(`/api/circuit/${jour}/${t.numero}/ordre`, 'PUT', { ids }).then(() => { if (message) dire(message); });
  return true;
}

function deplacer(id, place) {
  const t = remplis().find(x => x.commandes.some(o => o.id === id)), ids = t.commandes.map(o => o.id);
  ids.splice(ids.indexOf(id), 1);
  ids.splice(Math.max(0, Math.min(place, ids.length)), 0, id);
  if (ids.some((x, i) => x !== t.commandes[i].id)) changerOrdre(t, ids);
}

async function optimiserCamion(t, bouton) {
  const liste = places(t);
  if (charge(t) && !confirm(`${nomCamion(t)} est déjà en partie chargé dans l’ordre actuel. Calculer un nouvel ordre changera aussi l’ordre de chargement. Continuer ?`)) return;
  sessionStorage.setItem('averti-' + jour + t.numero, '1');
  bouton.disabled = true; bouton.textContent = 'Calcul en cours…';
  try {
    const D = await matrice([donnees.depot, ...liste.map(o => o.lieu)]);
    const fixes = liste.map((o, i) => o.fixe ? i : null);
    const ordre = optimiser(D, fixes), actuel = liste.map((_, i) => i + 1);
    const gain = coutTournee(D, actuel) - coutTournee(D, ordre);
    if (!ordre.length || gain < 30) { dire('L’ordre actuel est déjà le plus court.'); return afficher(); }
    const ids = [...ordre.map(i => liste[i - 1].id), ...sansAdresse(t).map(o => o.id)];
    changerOrdre(t, ids, `Nouvel ordre : ${duree(gain * (1 + donnees.marge / 100))} de route en moins.`);
  } catch (e) {
    dire(e.message, true);
    afficher();
  }
}

// ---------- Adresse d'un magasin ou du dépôt ----------
const dialogue = document.getElementById('dialogue'), formLieu = document.getElementById('lieu');
let miniCarte = null, repere = null, cible = null, choisi = null; // cible : { nom } ou { depot: true }

function ouvrirLieu(c) {
  cible = c;
  const m = c.depot ? donnees.depot : donnees.magasins.find(x => x.nom.toLowerCase() === c.nom.toLowerCase());
  choisi = m && m.lat !== null && m.lat !== undefined ? { adresse: m.adresse, lat: m.lat, lng: m.lng } : null;
  document.getElementById('dialogue-titre').textContent = c.depot ? 'Point de départ des camions' : 'Adresse de ' + c.nom;
  formLieu.elements.q.value = m?.adresse || '';
  formLieu.elements.arret.value = m?.arret ?? '';
  formLieu.elements.arret.placeholder = `${donnees.arret} (par défaut)`;
  document.getElementById('champ-arret').hidden = !!c.depot;
  document.getElementById('resultats').innerHTML = '';
  dialogue.showModal();
  if (!miniCarte) {
    miniCarte = creerCarte('mini-carte');
    miniCarte.on('click', e => poser(e.latlng.lat, e.latlng.lng, true));
  }
  miniCarte.invalidateSize();
  if (repere) { repere.remove(); repere = null; }
  if (choisi) poser(choisi.lat, choisi.lng); else miniCarte.setView(donnees.depot ? [donnees.depot.lat, donnees.depot.lng] : [49.3, -1.2], 9);
  aideRepere();
  if (!choisi && m?.adresse) chercher(); else formLieu.elements.q.focus();
}

function aideRepere() {
  document.getElementById('aide-repere').textContent = choisi
    ? 'Si besoin, déplacez le repère rouge ou touchez la carte pour le placer devant l’entrée de livraison.'
    : 'Cherchez l’adresse, ou touchez la carte à l’endroit exact.';
}

function poser(lat, lng, aLaMain) {
  if (aLaMain) choisi = { adresse: choisi?.adresse || formLieu.elements.q.value.trim(), lat, lng };
  if (!repere) {
    repere = L.marker([lat, lng], { draggable: true, icon: pastille('●', '#c8321f') }).addTo(miniCarte);
    repere.on('dragend', () => { const p = repere.getLatLng(); choisi = { ...choisi, lat: p.lat, lng: p.lng }; });
  } else repere.setLatLng([lat, lng]);
  if (!aLaMain) miniCarte.setView([lat, lng], 16);
  aideRepere();
}

let trouvees = [];
async function chercher() {
  const q = formLieu.elements.q.value.trim(), liste = document.getElementById('resultats');
  if (q.length < 3) return formLieu.elements.q.focus();
  liste.innerHTML = '<li class="doux">Recherche…</li>';
  try {
    trouvees = await chercherAdresse(q);
    liste.innerHTML = trouvees.length ? trouvees.map((r, i) => `<li><button type="button" class="btn" data-resultat="${i}">${esc(r.adresse)}</button></li>`).join('')
      : '<li class="doux">Aucune adresse trouvée. Vérifiez la ville, ou touchez la carte à l’endroit exact.</li>';
  } catch (e) { liste.innerHTML = `<li class="alerte">${esc(e.message)}</li>`; }
}

async function garderLieu() {
  if (!choisi) return dire('Choisissez une adresse dans la liste, ou touchez la carte.', true);
  const arret = formLieu.elements.arret.value.trim();
  if (!cible.depot && arret && !/^\d+$/.test(arret)) return dire('Temps sur place : indiquez un nombre de minutes.', true);
  dialogue.close();
  if (cible.depot) await agir('/api/circuit/reglages', 'PUT', { depot: choisi });
  else await agir('/api/circuit/magasin', 'PUT', { nom: cible.nom, adresse: choisi.adresse, lat: choisi.lat, lng: choisi.lng, arret });
}

formLieu.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.chercher) { e.preventDefault(); chercher(); }
  else if (b.dataset.garder) { e.preventDefault(); garderLieu(); }
  else if (b.dataset.resultat) {
    choisi = { ...trouvees[+b.dataset.resultat] };
    document.getElementById('resultats').innerHTML = `<li class="prise">${esc(choisi.adresse)}</li>`;
    poser(choisi.lat, choisi.lng);
  }
});
formLieu.elements.q.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); chercher(); } });
formLieu.elements.arret.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); garderLieu(); } });

// ---------- Gestes ----------
async function changerJour(j) {
  const avant = jour;
  jour = j;
  sessionStorage.setItem('jour', j);
  try {
    await file;
    recevoir(await api('/api/circuit/' + j));
  } catch (e) { jour = avant; dire(e.message, true); }
  afficher();
}

document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || !donnees || b.closest('#dialogue')) return;
  const d = b.dataset;
  if (d.jour) changerJour(d.jour);
  else if (d.voir) {
    choix = d.voir; afficher(); panneau.scrollTop = 0;
    if (choix === 'historique') chargerHistorique();
  } else if (d.imprimerHisto) {
    const t = histo.liste.find(x => x.date + '|' + x.numero === d.imprimerHisto);
    document.getElementById('feuille').innerHTML = feuilleHistorique(t);
    const titre = document.title;
    document.title = `Tournée ${t.camion} ${t.date}`; // nom proposé pour le PDF
    print();
    document.title = titre;
  } else if (d.histo) {
    if (histo.ouverts.has(d.histo)) histo.ouverts.delete(d.histo); else histo.ouverts.add(d.histo);
    afficher();
  }
  else if (d.depot) ouvrirLieu({ depot: true });
  else if (d.adresse) ouvrirLieu({ nom: d.adresse });
  else if (d.optimiser) optimiserCamion(camion(d.optimiser), b);
  else if (d.monter || d.descendre) {
    const id = +(d.monter || d.descendre), t = camion(choix), i = t.commandes.findIndex(o => o.id === id);
    deplacer(id, d.monter ? i - 1 : i + 1);
  } else if (d.place) {
    const t = camion(choix), o = t.commandes.find(x => x.id === +d.place);
    const r = prompt(`Nouvelle place de ${o.magasin} (de 1 à ${t.commandes.length})`, o.position);
    if (r === null) return;
    const p = parseInt(r, 10);
    if (!(p >= 1 && p <= t.commandes.length)) return dire(`Indiquez un nombre de 1 à ${t.commandes.length}.`, true);
    deplacer(o.id, p - 1);
  } else if (d.fixer) {
    const o = camion(choix).commandes.find(x => x.id === +d.fixer);
    o.fixe = !o.fixe;
    afficher();
    agir(`/api/circuit/commandes/${o.id}/fixe`, 'PUT', { fixe: o.fixe });
  } else if (d.renommer) {
    const l = donnees.livreurs.find(x => x.id === +d.renommer), nom = prompt('Nouveau nom du livreur', l.nom);
    if (nom && nom.trim()) agir('/api/livreurs/' + l.id, 'PUT', { nom });
  } else if (d.code) {
    const l = donnees.livreurs.find(x => x.id === +d.code);
    const code = prompt(`Nouveau code de ${l.nom}. L’ancien ne marchera plus.\nLaissez vide pour 6 chiffres au hasard.`, '');
    if (code === null) return;
    agir('/api/livreurs/' + l.id, 'PUT', { code }).then(r => { if (r?.code) { codeMontre = { nom: l.nom, code: r.code }; afficher(); } });
  } else if (d.supprimer) {
    const l = donnees.livreurs.find(x => x.id === +d.supprimer);
    if (confirm(`Supprimer ${l.nom} ? Son code ne marchera plus, et ses camions n’auront plus de livreur.`)) agir('/api/livreurs/' + l.id, 'DELETE');
  } else if (d.cacherCode) { codeMontre = null; afficher(); }
});

document.addEventListener('change', e => {
  const t = e.target, d = t.dataset;
  if (d.livreur) {
    const c = camion(d.livreur);
    c.livreur = +t.value || null;
    agir(`/api/circuit/${jour}/${c.numero}`, 'PUT', { livreur: +t.value });
  } else if (d.depart && t.value) {
    camion(d.depart).depart = t.value;
    agir(`/api/circuit/${jour}/${d.depart}`, 'PUT', { depart: t.value });
  }
});

document.addEventListener('submit', async e => {
  const f = e.target;
  if (f.id === 'lieu') return;
  e.preventDefault();
  if (f.id === 'periode-histo') {
    const { du, au } = f.elements;
    if (!du.value || !au.value) return dire('Choisissez les deux dates.', true);
    if (du.value > au.value) return dire('La date de début est après la date de fin.', true);
    Object.assign(histo, { du: du.value, au: au.value, liste: null });
    afficher();
    return chargerHistorique();
  }
  if (f.id === 'temps') {
    const { arret, marge } = f.elements;
    if (!/^\d+$/.test(arret.value.trim()) || !/^\d+$/.test(marge.value.trim())) return dire('Indiquez des nombres entiers.', true);
    await agir('/api/circuit/reglages', 'PUT', { arret: +arret.value, marge: +marge.value });
    dire('Réglages enregistrés.');
  } else if (f.id === 'nouveau-livreur') {
    const { nom, code } = f.elements;
    if (!nom.value.trim()) { nom.focus(); return dire('Indiquez le nom du livreur.', true); }
    const r = await agir('/api/livreurs', 'POST', { nom: nom.value, code: code.value });
    if (r?.code) { codeMontre = { nom: nom.value.trim(), code: r.code }; afficher(); }
  }
});

// Glisser un magasin dans la liste (à la souris).
panneau.addEventListener('dragstart', e => {
  const li = e.target.closest?.('[data-arret]');
  if (!li) return;
  glisse = +li.dataset.arret;
  e.dataTransfer.setData('text/plain', '');
  e.dataTransfer.effectAllowed = 'move';
});
panneau.addEventListener('dragover', e => {
  const li = glisse && e.target.closest('[data-arret]');
  if (!li) return;
  e.preventDefault();
  panneau.querySelectorAll('.dessus').forEach(x => x.classList.remove('dessus'));
  li.classList.add('dessus');
});
panneau.addEventListener('drop', e => {
  const li = glisse && e.target.closest('[data-arret]');
  if (!li) return;
  e.preventDefault();
  const t = camion(choix), cibleId = +li.dataset.arret, id = glisse;
  glisse = null;
  if (cibleId !== id) deplacer(id, t.commandes.findIndex(o => o.id === cibleId));
  else afficher();
});
addEventListener('dragend', () => { if (glisse) { glisse = null; afficher(); } });

// Les changements des autres tablettes et des livreurs arrivent toutes les 15 secondes.
setInterval(() => {
  const ecrit = document.activeElement?.matches('input, select');
  if (donnees && !document.hidden && !enCours && !dialogue.open && !ecrit && !glisse) actualiser().catch(() => {});
}, 15000);

(async () => {
  try {
    recevoir(await api('/api/circuit/' + jour));
    afficher();
    if (choix === 'historique') chargerHistorique();
  } catch (e) {
    panneau.innerHTML = `<div class="carte vide"><p>${esc(e.message)}</p><button class="btn" onclick="location.reload()">Réessayer</button></div>`;
  }
})();
