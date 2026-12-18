'use strict';
// Outils communs à la page Circuit (administrateur) et à la page des livreurs :
// échanges avec le serveur, calcul des trajets, meilleur ordre de livraison, heures d'arrivée et carte.

const esc = t => String(t).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const local = d => d.toLocaleDateString('sv-SE'); // AAAA-MM-JJ à l'heure locale
const kg = n => n.toLocaleString('fr-FR', { maximumFractionDigits: 2 });
const pluriel = (n, mot) => n + ' ' + mot + (n > 1 ? 's' : '');
const aujourdhui = () => local(new Date());
const midi = j => new Date(j + 'T12:00');
const decaler = (j, n) => { const d = midi(j); d.setDate(d.getDate() + n); return local(d); };
const enDate = (j, options) => midi(j).toLocaleDateString('fr-FR', options);
const JOURS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const rang = j => (midi(j).getDay() + 6) % 7; // 0 = lundi
const maintenant = () => new Date().toLocaleString('sv-SE').slice(0, 16).replace(' ', 'T');
const nomCamion = c => c.nom || 'Camion ' + c.numero;
// Les mêmes couleurs que sur la page Livraisons.
const COULEURS = ['#1f5fbf', '#b3430b', '#6b3fb5', '#0b7285', '#b0246f', '#4d6b12', '#5b4636', '#3d4b63'];
const teinte = c => COULEURS[(c.numero - 1) % 8];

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
    throw new Error('Pas de connexion : rien n’a été enregistré.');
  } finally { clearTimeout(limite); }
  document.getElementById('hors-ligne').hidden = true;
  if (r.status === 401) { location.href = '/connexion'; throw new Error('Reconnectez-vous.'); }
  const data = await r.json().catch(() => ({ erreur: 'Le serveur ne répond pas correctement.' }));
  if (!r.ok) throw Object.assign(new Error(data.erreur), data, { statut: r.status });
  return data;
}

let minuterie;
function dire(texte, erreur) {
  const m = document.getElementById('message');
  m.textContent = texte; m.className = 'message' + (erreur ? ' erreur' : ''); m.hidden = false;
  clearTimeout(minuterie);
  minuterie = setTimeout(() => { m.hidden = true; }, erreur ? 6000 : 3500);
}

// Le poids d'une caisse dépend du fruit : on parle en caisses aux livreurs.
function enCaisses(lignes) {
  let caisses = 0, reste = 0, pieces = 0;
  for (const l of lignes) {
    if (l.unite !== 'kg') { pieces += l.quantite; continue; }
    const g = Math.round(l.quantite * 1000), caisse = (l.kg_caisse || 5) * 1000;
    caisses += Math.floor(g / caisse);
    reste += g % caisse;
  }
  return [caisses && pluriel(caisses, 'caisse'), reste && kg(reste / 1000) + ' kg', pieces && kg(pieces) + ' pièces'].filter(Boolean).join(' + ');
}

// ---------- Adresses (Géoplateforme de l'IGN, gratuite) ----------
async function chercherAdresse(texte) {
  const r = await fetch('https://data.geopf.fr/geocodage/search?limit=6&q=' + encodeURIComponent(texte))
    .catch(() => { throw new Error('Recherche d’adresse impossible : vérifiez la connexion.'); });
  if (!r.ok) throw new Error('La recherche d’adresse ne répond pas. Réessayez dans un instant.');
  const d = await r.json();
  return d.features.map(f => ({ adresse: f.properties.label, lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
}

// ---------- Trajets (OSRM, gratuit, sans compte) ----------
const OSRM = 'https://router.project-osrm.org';

async function osrm(chemin) {
  const arret = new AbortController(), limite = setTimeout(() => arret.abort(), 25000);
  let r;
  try { r = await fetch(OSRM + chemin, { signal: arret.signal }); } catch {
    throw new Error('Le calcul d’itinéraire ne répond pas. Réessayez dans un instant.');
  } finally { clearTimeout(limite); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.code !== 'Ok') throw new Error(r.status === 429 ? 'Trop de calculs d’un coup : réessayez dans quelques secondes.' : 'Itinéraire introuvable pour ces adresses.');
  return d;
}

// cle : « lng,lat;lng,lat;… », du dépôt au dépôt, telle que donnée par le serveur.
async function calculerTrajet(cle) {
  const d = await osrm(`/route/v1/driving/${cle}?overview=full&geometries=polyline&steps=false`);
  const route = d.routes[0];
  return { cle, legs: route.legs.map(l => l.duration), distances: route.legs.map(l => l.distance), geometrie: route.geometry };
}

// Durées en secondes entre tous les points (le premier est le dépôt).
async function matrice(points) {
  const d = await osrm(`/table/v1/driving/${points.map(p => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(';')}?annotations=duration`);
  return d.durations.map(l => l.map(x => x ?? 1e9));
}

// Décode le tracé compressé renvoyé par OSRM.
function decoder(texte) {
  const points = [];
  let i = 0, lat = 0, lng = 0;
  while (i < texte.length) {
    for (const axe of [0, 1]) {
      let b, decal = 0, val = 0;
      do { b = texte.charCodeAt(i++) - 63; val |= (b & 31) << decal; decal += 5; } while (b >= 32);
      const v = val & 1 ? ~(val >> 1) : val >> 1;
      if (axe === 0) lat += v; else lng += v;
    }
    points.push([lat / 1e5, lng / 1e5]);
  }
  return points;
}

// ---------- Meilleur ordre de livraison ----------
// D : durées entre points (0 = dépôt, puis les magasins 1..n). places[k] : la place (0..n-1) imposée au magasin k+1, ou null.
// Renvoie l'ordre des magasins (1..n) qui fait la tournée la plus courte, retour au dépôt compris.
function optimiser(D, places) {
  const n = places.length;
  if (n <= 1) return n ? [1] : [];
  return n <= 14 ? exact(D, places) : approche(D, places);
}

const coutTournee = (D, ordre) => ordre.reduce((s, x, i) => s + D[i ? ordre[i - 1] : 0][x], 0) + D[ordre[ordre.length - 1]][0];

// Toutes les possibilités, sans les refaire (programmation dynamique) : le meilleur ordre, à coup sûr.
function exact(D, places) {
  const n = places.length, N = 1 << n;
  const reservee = new Array(n).fill(-1);
  places.forEach((p, k) => { if (p !== null) reservee[p] = k; });
  const permis = (k, rangVisite) => (places[k] === null || places[k] === rangVisite) && (reservee[rangVisite] === -1 || reservee[rangVisite] === k);
  const cout = new Float64Array(N * n).fill(Infinity), avant = new Int8Array(N * n).fill(-1);
  for (let k = 0; k < n; k++) if (permis(k, 0)) cout[(1 << k) * n + k] = D[0][k + 1];
  for (let masque = 1; masque < N; masque++) {
    let r = 0; for (let x = masque; x; x &= x - 1) r++; // magasins déjà livrés
    for (let k = 0; k < n; k++) {
      const c = cout[masque * n + k];
      if (c === Infinity) continue;
      for (let j = 0; j < n; j++) {
        if (masque & (1 << j) || !permis(j, r)) continue;
        const m2 = masque | (1 << j), v = c + D[k + 1][j + 1];
        if (v < cout[m2 * n + j]) { cout[m2 * n + j] = v; avant[m2 * n + j] = k; }
      }
    }
  }
  let fin = -1, meilleur = Infinity;
  for (let k = 0; k < n; k++) {
    const v = cout[(N - 1) * n + k] + D[k + 1][0];
    if (v < meilleur) { meilleur = v; fin = k; }
  }
  const ordre = [];
  for (let masque = N - 1, k = fin; k >= 0;) { ordre.unshift(k + 1); const p = avant[masque * n + k]; masque ^= 1 << k; k = p; }
  return ordre;
}

// Au-delà de 14 magasins : plusieurs départs, puis on améliore tant qu'un déplacement fait gagner du temps.
function approche(D, places) {
  const n = places.length, libres = [], fixes = new Array(n).fill(0);
  places.forEach((p, k) => { if (p !== null) fixes[p] = k + 1; });
  for (let i = 0; i < n; i++) if (!fixes[i]) libres.push(i);
  const mobiles = places.map((p, k) => p === null ? k + 1 : 0).filter(Boolean);
  const monter = suite => { const o = [...fixes]; libres.forEach((place, i) => { o[place] = suite[i]; }); return o; };
  const evaluer = suite => coutTournee(D, monter(suite));
  let meilleur = null, meilleurCout = Infinity;
  for (let essai = 0; essai < 24; essai++) {
    // Départ : le plus proche à chaque fois (avec un peu de hasard après le premier essai).
    const reste = new Set(mobiles), suite = [];
    for (const place of libres) {
      const precedent = place ? (fixes[place - 1] || suite[suite.length - 1] || 0) : 0;
      const choix = [...reste].sort((a, b) => D[precedent][a] - D[precedent][b]);
      const pris = choix[essai && Math.random() < 0.3 ? Math.min(1, choix.length - 1) : 0];
      suite.push(pris); reste.delete(pris);
    }
    let cout = evaluer(suite), mieux = true;
    while (mieux) {
      mieux = false;
      for (let i = 0; i < suite.length - 1; i++) for (let j = i + 1; j < suite.length; j++) {
        const inverse = [...suite.slice(0, i), ...suite.slice(i, j + 1).reverse(), ...suite.slice(j + 1)];
        const c1 = evaluer(inverse);
        if (c1 < cout - 1e-6) { suite.splice(0, suite.length, ...inverse); cout = c1; mieux = true; }
        const deplace = [...suite]; deplace.splice(j, 0, deplace.splice(i, 1)[0]);
        const c2 = evaluer(deplace);
        if (c2 < cout - 1e-6) { suite.splice(0, suite.length, ...deplace); cout = c2; mieux = true; }
      }
    }
    if (cout < meilleurCout) { meilleurCout = cout; meilleur = suite; }
  }
  return monter(meilleur);
}

// ---------- Heures ----------
const enMinutes = h => h ? +h.slice(0, 2) * 60 + +h.slice(3, 5) : null;
const heure = m => { const j = Math.floor(m / 1440), x = Math.round(m) % 1440; return `${Math.floor(x / 60)} h ${String(x % 60).padStart(2, '0')}${j > 0 ? ' (+' + j + ' j)' : ''}`; };
const duree = s => { const m = Math.round(s / 60); return m < 60 ? m + ' min' : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };
const km = m => kg(Math.round(m / 100) / 10) + ' km';

// Heures prévues de chaque arrêt. Dès qu'un magasin est marqué livré, la suite repart de l'heure réelle.
// Renvoie { arrets: [{ arrivee, depart, route, distance } | null], retour, distance } : heures en minutes depuis minuit,
// temps de route en secondes, marge comprise.
function horaires(t, reglages) {
  if (!t.trajet || !t.depart) return null;
  const marge = 1 + reglages.marge / 100, legs = t.trajet.legs, dist = t.trajet.distances;
  let temps = enMinutes(t.depart), i = 0, total = 0;
  const arrets = t.commandes.map(o => {
    if (!o.lieu || o.lieu.lat === null) return null;
    const route = legs[i] / 60 * marge, distance = dist[i];
    total += distance; i++;
    const arrivee = temps + route, sur = o.lieu.arret ?? reglages.arret;
    const reel = o.livre_a && o.livre_a.slice(0, 10) === t.date ? enMinutes(o.livre_a.slice(11)) : null;
    temps = reel ?? arrivee + sur;
    return { arrivee, depart: temps, route: legs[i - 1] * marge, distance, reel };
  });
  total += dist[i];
  return { arrets, retour: temps + legs[i] / 60 * marge, distance: total, routeRetour: legs[i] * marge };
}

// ---------- Carte (Leaflet + OpenStreetMap) ----------
function creerCarte(element) {
  const carte = L.map(element, { zoomSnap: 0.5 }).setView([49.3, -1.2], 9);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; contributeurs OpenStreetMap',
  }).addTo(carte);
  return carte;
}

const pastille = (texte, couleur, classe = '') => L.divIcon({
  className: 'repere ' + classe, iconSize: [30, 30], iconAnchor: [15, 15],
  html: `<span style="background:${couleur}">${texte}</span>`,
});
const DEPOT = () => L.divIcon({ className: 'repere depot', iconSize: [34, 34], iconAnchor: [17, 17], html: '<span>D</span>' });

// Dessine une tournée sur un calque : tracé, puis un repère numéroté par magasin.
function dessinerTournee(calque, t, couleur, options = {}) {
  const points = [];
  if (t.trajet) {
    const ligne = decoder(t.trajet.geometrie);
    L.polyline(ligne, { color: couleur, weight: options.epais ? 6 : 4, opacity: options.pale ? 0.35 : 0.85 }).addTo(calque);
    points.push(...ligne);
  }
  let rangCarte = 0;
  t.commandes.forEach(o => {
    if (!o.lieu || o.lieu.lat === null) return;
    rangCarte++;
    const m = L.marker([o.lieu.lat, o.lieu.lng], {
      icon: pastille(o.position, couleur, o.livre_a ? 'livre' : ''), zIndexOffset: 100 + rangCarte, keyboard: false,
    }).bindTooltip(`${o.position}. ${esc(o.magasin)}`);
    if (options.clic) m.on('click', () => options.clic(o));
    m.addTo(calque);
    points.push([o.lieu.lat, o.lieu.lng]);
  });
  return points;
}

const lienGps = l => `https://www.google.com/maps/dir/?api=1&destination=${l.lat},${l.lng}&travelmode=driving`;
const lienWaze = l => `https://waze.com/ul?ll=${l.lat},${l.lng}&navigate=yes`;
