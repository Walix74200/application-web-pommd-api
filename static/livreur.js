'use strict';
// Page du livreur : seulement ses tournées, dans l'ordre décidé au bureau, avec les heures prévues.

let donnees = null, confirmees = '', enCours = 0;
let choix = sessionStorage.getItem('tournee') || ''; // « date|numéro »
const haut = document.getElementById('haut'), panneau = document.getElementById('panneau');
const carte = creerCarte('carte'), calque = L.layerGroup().addTo(carte);
let cadre = '';
const calcules = new Map(); // tracés calculés ici quand le bureau ne l'a pas encore fait

const cleTournee = t => t.date + '|' + t.numero;
const tournee = () => donnees.tournees.find(t => cleTournee(t) === choix);
const avecTrajet = t => ({ ...t, trajet: t.trajet || calcules.get(t.cle) || null });
const place = o => o.lieu && o.lieu.lat !== null;
const quelJour = j => j === aujourdhui() ? 'Aujourd’hui' : j === decaler(aujourdhui(), 1) ? 'Demain' : JOURS[rang(j)] + ' ' + enDate(j, { day: 'numeric' });

async function charger() {
  const d = await api('/api/livreur?jour=' + aujourdhui());
  if (enCours) return;
  const change = JSON.stringify(d) !== confirmees;
  donnees = d; confirmees = JSON.stringify(d);
  if (change) afficher();
}

function afficher() {
  if (!donnees.tournees.some(t => cleTournee(t) === choix)) choix = donnees.tournees[0] ? cleTournee(donnees.tournees[0]) : '';
  sessionStorage.setItem('tournee', choix);
  const brute = tournee();
  document.getElementById('carte').hidden = !brute;
  if (!brute) {
    haut.innerHTML = '';
    panneau.innerHTML = '<div class="carte vide"><p>Aucune tournée prévue pour vous dans les 7 prochains jours.</p><p class="doux">La page se met à jour toute seule.</p></div>';
    return;
  }
  const t = avecTrajet(brute), h = horaires(t, donnees);
  if (!t.trajet && t.cle && !calcules.has(t.cle)) calculer(t.cle);
  haut.innerHTML = donnees.tournees.length > 1 ? `<div class="choix-camions">${donnees.tournees.map(x => `
    <button class="btn camion-choix" style="--c:${teinte(x)}" data-tournee="${cleTournee(x)}" aria-pressed="${cleTournee(x) === choix}">${quelJour(x.date)} · ${esc(nomCamion(x))}</button>`).join('')}</div>` : '';
  const restants = t.commandes.filter(o => !o.livre_a), prochain = t.date === aujourdhui() ? restants[0] : null;
  const faits = t.commandes.length - restants.length;
  panneau.innerHTML = `
    <section class="carte bande" style="--c:${teinte(t)}">
      <div class="tete"><h2>${quelJour(t.date)} · ${esc(nomCamion(t))}</h2><span class="nb">${faits} / ${pluriel(t.commandes.length, 'magasin')}</span></div>
      <p>${t.depart ? `Départ <b>${heure(enMinutes(t.depart))}</b>` : 'Heure de départ pas encore indiquée'}${h ? ` · retour vers <b>${heure(h.retour)}</b> · <span class="nb">${km(h.distance)}</span>` : ''}</p>
      ${restants.length > 0 && restants.some(place) ? `<a class="btn" href="${toutGps(t, restants)}" target="_blank" rel="noopener">Ouvrir la suite de la tournée dans Google Maps</a>` : ''}
    </section>
    ${prochain ? `<h2 class="titre-section">Prochain arrêt</h2>${arret(t, prochain, h, true)}` : t.date === aujourdhui() && !restants.length ? '<div class="carte rappel"><b>Tous les magasins sont livrés.</b> Bon retour !</div>' : ''}
    <h2 class="titre-section">Tous les arrêts, dans l’ordre</h2>
    <ol class="liste">${t.commandes.map(o => `<li>${arret(t, o, h, false)}</li>`).join('')}</ol>
    ${h ? `<p class="somme">Retour au dépôt vers <b>${heure(h.retour)}</b>${donnees.depot?.adresse ? ` <span class="doux">· ${esc(donnees.depot.adresse)}</span>` : ''}</p>` : ''}`;
  dessiner(t);
}

function arret(t, o, h, grand) {
  const a = h?.arrets[t.commandes.indexOf(o)], l = o.lieu;
  const tel = l?.telephone ? `<a class="btn" href="tel:${esc(l.telephone.replace(/[^+\d]/g, ''))}">Appeler</a>` : '';
  return `
    <article class="carte arret-livreur ${grand ? 'prochain' : ''} ${o.livre_a ? 'fait' : ''}">
      <div class="tete"><h3><span class="num" style="background:${teinte(t)}">${o.position}</span> ${esc(o.magasin)}</h3>
        ${o.livre_a ? `<b class="prise">Livré à ${heure(enMinutes(o.livre_a.slice(11)))}</b>` : a ? `<b class="nb">${heure(a.arrivee)}</b>` : ''}</div>
      <p class="doux">${place(o) ? esc(l.adresse || 'Position sur la carte') : '<span class="alerte">Adresse non renseignée : demandez au bureau.</span>'}</p>
      ${l?.interlocuteur ? `<p>Contact : ${esc(l.interlocuteur)}${l.telephone ? ' · ' + esc(l.telephone) : ''}</p>` : ''}
      <p><b>${enCaisses(o.lignes)}</b></p>
      ${grand ? `<p class="doux">${o.lignes.map(x => `${esc(x.produit)}${x.kg_caisse === 14 ? ' (caisses de 14 kg)' : ''} : ${enCaisses([x])}`).join(' · ')}</p>` : ''}
      ${o.note ? `<div class="note">${esc(o.note)}</div>` : ''}
      <div class="ligne">
        ${place(o) && !o.livre_a ? `<a class="btn ${grand ? 'principal' : ''}" href="${lienGps(l)}" target="_blank" rel="noopener">Y aller (Google Maps)</a><a class="btn" href="${lienWaze(l)}" target="_blank" rel="noopener">Waze</a>` : ''}
        ${tel}
        ${t.date === aujourdhui() ? (o.livre_a ? `<button class="btn" data-annuler="${o.id}">Annuler « livré »</button>` : `<button class="btn ${grand ? 'principal' : ''}" data-livre="${o.id}">Livré</button>`) : ''}
      </div>
    </article>`;
}

// Google Maps accepte 9 étapes : on donne les prochaines, puis le dépôt.
function toutGps(t, restants) {
  const pts = restants.filter(place).slice(0, 9).map(o => `${o.lieu.lat},${o.lieu.lng}`);
  const fin = donnees.depot ? `${donnees.depot.lat},${donnees.depot.lng}` : pts.pop();
  return `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${fin}${pts.length ? '&waypoints=' + encodeURIComponent(pts.join('|')) : ''}`;
}

function dessiner(t) {
  calque.clearLayers();
  const points = dessinerTournee(calque, t, teinte(t), { epais: true, clic: o => document.querySelector(`[data-livre="${o.id}"], [data-annuler="${o.id}"]`)?.closest('article').scrollIntoView({ block: 'center', behavior: 'smooth' }) });
  if (donnees.depot) {
    L.marker([donnees.depot.lat, donnees.depot.lng], { icon: DEPOT() }).bindTooltip('Dépôt').addTo(calque);
    points.push([donnees.depot.lat, donnees.depot.lng]);
  }
  const cle = choix + '|' + points.length;
  if (points.length && cle !== cadre) { cadre = cle; carte.invalidateSize(); carte.fitBounds(points, { padding: [24, 24], maxZoom: 15 }); }
}

async function calculer(cle) {
  calcules.set(cle, null);
  try { calcules.set(cle, await calculerTrajet(cle)); } catch { calcules.delete(cle); return; }
  afficher();
}

async function marquer(id, livre) {
  const o = donnees.tournees.flatMap(t => t.commandes).find(x => x.id === id);
  o.livre_a = livre ? maintenant() : null;
  afficher();
  enCours++;
  try {
    const d = await api('/api/livreur/livre/' + id + '?jour=' + aujourdhui(), 'PUT', { livre, heure: o.livre_a });
    donnees = d; confirmees = JSON.stringify(d);
  } catch (e) {
    dire(e.message, true);
    donnees = JSON.parse(confirmees);
  } finally { enCours--; }
  afficher();
}

document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || !donnees) return;
  if (b.dataset.tournee) { choix = b.dataset.tournee; afficher(); scrollTo(0, 0); }
  else if (b.dataset.livre) marquer(+b.dataset.livre, true);
  else if (b.dataset.annuler && confirm('Ce magasin n’est pas encore livré ?')) marquer(+b.dataset.annuler, false);
});

setInterval(() => { if (donnees && !document.hidden && !enCours) charger().catch(() => {}); }, 30000);
document.addEventListener('visibilitychange', () => { if (donnees && !document.hidden) charger().catch(() => {}); });

charger().catch(e => {
  panneau.innerHTML = `<div class="carte vide"><p>${esc(e.message)}</p><button class="btn" onclick="location.reload()">Réessayer</button></div>`;
});
