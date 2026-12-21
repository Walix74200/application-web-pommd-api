# application-vente-magasin-(Pommd-api)

Dans ce projet j'ai pour objectif de créer une transition numérique d'une entreprise d'arboriculture afin d'optimiser des commandes et d'analyser les données de ventes.

## Fonctionnalités

**Livraisons**
- **Magasins** : liste des clients avec interlocuteur, téléphone, note, date du dernier appel et jours où les appeler (lundi bleu, mardi vert, mercredi jaune, jeudi orange, vendredi rouge). Les magasins à appeler aujourd’hui sont en haut de la liste, avec une légende modifiable des secteurs de livraison. Un magasin qui n’a pas répondu passe dans la liste repliable « À rappeler », triée par heure de rappel ; il en sort dès qu’il a répondu ou commandé. Les notes laissées par les livreurs sont rappelées ici et à la prise de la commande suivante, avec le nom du livreur, jusqu’à « Réglé ».
- **Commandes** : saisie en caisses avec conversion en kilos (pommes en caisses de 5 ou 14 kg), et historique des commandes de chaque magasin.
- **Répartition** : commandes à placer dans les camions, jour par jour, avec une recherche par numéro de secteur, le poids total de chaque camion et sa limite de poids (fixée une fois pour toutes). Le bouton « Vue carte » montre où se trouvent les magasins à répartir ; la recherche filtre aussi la carte et les magasins cochés ressortent en jaune.
- **À préparer** : nombre de caisses par variété pour les magasins ou les jours choisis.
- **Chargement** : ordre de chargement, cases à cocher avec le nombre de caisses restant à charger, hauteur des piles, caisses supplémentaires et retours.
- **Feuille de tournée** imprimable au format A4 pour chaque camion.
- **Export Excel** filtrable par période, magasin et variété.

**Circuit** (itinéraires)
- Adresse de chaque magasin et point de départ des camions, placés sur une carte.
- Calcul du meilleur ordre de livraison de chaque camion, retour au dépôt compris ; des magasins peuvent être fixés à leur place, et l'ordre reste modifiable à la main.
- Heure de départ, heures d'arrivée prévues à chaque magasin et heure de retour, avec un temps sur place et une marge réglables.
- Carte de toutes les tournées du jour.
- Un code d'accès par livreur : chacun voit seulement sa tournée, ouvre la navigation (Google Maps ou Waze) et marque ses livraisons ; les heures suivantes sont recalculées. Il peut laisser une note sur chaque magasin (un manque, par exemple). Les tournées des jours suivants sont visibles, mais sans navigation ni action avant le jour de livraison.
- Suivi de l'avancement de chaque camion pour l'administrateur : magasins livrés, dernier et prochain arrêt, avance ou retard.
- Historique des tournées : chaque livraison est conservée (heure d'arrivée réelle et prévue, adresse, kilos, kilomètres), avec une feuille imprimable ou enregistrable en PDF pour chaque camion.

Les modifications sont visibles sur les autres appareils en quelques secondes.

**Vente en magasin** : panier, gestion du stock, historique et statistiques des ventes.

## Technologies

- Python, Flask, SQLAlchemy et SQLite
- JavaScript, HTML et CSS
- openpyxl pour l'export Excel
- Leaflet et OpenStreetMap pour les cartes, OSRM pour les trajets, Géoplateforme de l'IGN pour les adresses (services gratuits, sans compte)

## Installation

```
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python app.py
```

Le site est ensuite disponible sur http://localhost:5003. Sous Windows, `lancer.bat` le démarre et ouvre le navigateur.

À la première ouverture, le site demande de choisir le code administrateur. Les codes des livreurs se créent ensuite dans **Circuit** > **Réglages et livreurs**.

## Mise en ligne sur PythonAnywhere

1. Créer un compte, puis dans l'onglet **Web** : **Add a new web app** > **Flask** > **Python 3.13**
   (garder le chemin proposé, `mysite/flask_app.py`).
2. Lancer `python creer_archive.py` et envoyer `site-livraison.zip` dans le dossier `mysite` (onglet **Files**).
3. Dans une console Bash, depuis le dossier `mysite` :

       unzip -o site-livraison.zip
       pip3.13 install --user -r requirements.txt

4. Onglet **Web** : activer **Force HTTPS**, puis cliquer sur **Reload**.
5. Ouvrir le site tout de suite et choisir le code d'accès : c'est le premier visiteur qui le définit.

Pour une mise à jour, refaire les étapes 2 et 3, puis **Reload**. Les données sont conservées.

## Données

La base se trouve dans `instance/Database.db`. Elle est créée au premier lancement et n'est pas versionnée.
Copier ce fichier suffit à faire une sauvegarde.

## Code d'accès oublié

Dans le dossier du site, avec le Python de l'application :

    python -c "from app import *; app.app_context().push(); Reglage.query.filter_by(cle='code_acces').delete(); db.session.commit()"

Puis rouvrir le site pour en choisir un nouveau.
