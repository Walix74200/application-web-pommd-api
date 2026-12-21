import hmac
import json
import math
import os
import re
import secrets
import time
import uuid
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from flask import Flask, abort, g, jsonify, redirect, render_template, request, send_file, session, url_for
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlalchemy.schema import CreateColumn
from werkzeug.exceptions import HTTPException
from werkzeug.security import check_password_hash, generate_password_hash

from produits import ANCIENS_NOMS, GRANDE_CAISSE, PRODUITS, VARIETES

CAMIONS_PAR_DEFAUT = 5  # affichés chaque jour ; on peut en ajouter sans limite
A_REPARTIR = 0  # « camion » n° 0, sans date : toutes les commandes pas encore réparties

DOSSIER = os.path.dirname(os.path.abspath(__file__))
# DATA_DIR permet de tester sans toucher à la vraie base.
DATA_DIR = os.environ.get('DATA_DIR') or os.path.join(DOSSIER, 'instance')
os.makedirs(DATA_DIR, exist_ok=True)

app = Flask(__name__)
app.config.update(
    SQLALCHEMY_DATABASE_URI='sqlite:///' + os.path.join(DATA_DIR, 'Database.db').replace('\\', '/'),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE='Lax',
    PERMANENT_SESSION_LIFETIME=timedelta(days=90),
    MAX_CONTENT_LENGTH=1024 * 1024,
)
db = SQLAlchemy(app)


@event.listens_for(Engine, 'connect')
def activer_cles_etrangeres(connexion, _):
    connexion.execute('PRAGMA foreign_keys=ON')


# ----------------------
# TABLES
# ----------------------

class Item(db.Model):
    __tablename__ = 'items'
    Item_Id = db.Column(db.Integer, primary_key=True, unique=True)
    Category = db.Column(db.String(50), nullable=False)
    Category_Id = db.Column(db.Integer, nullable=False)
    Item_name = db.Column(db.String(100), nullable=False)
    Quantity_Available = db.Column(db.Integer, nullable=False)
    unit_price = db.Column(db.Float, nullable=False)


class Sale(db.Model):
    __tablename__ = 'sales'
    id = db.Column(db.Integer, primary_key=True)
    Order_Id = db.Column(db.String(20), nullable=False)
    Item_Id = db.Column(db.Integer, nullable=False)
    Item_name = db.Column(db.String(100), nullable=False)
    Quantity_Sold = db.Column(db.Integer, nullable=False)
    Sale_Amount = db.Column(db.Float, nullable=False)
    Date = db.Column(db.String(10), nullable=False)  # YYYY-MM-DD


class Camion(db.Model):
    """Un camion pour un jour donné."""
    __tablename__ = 'camions'
    __table_args__ = (db.UniqueConstraint('date', 'numero'),)
    id = db.Column(db.Integer, primary_key=True)
    date = db.Column(db.String(10), nullable=False, index=True)
    numero = db.Column(db.Integer, nullable=False)
    nom = db.Column(db.String(60), nullable=False, default='')  # vide : garde le dernier nom donné avant ce jour
    limite = db.Column(db.Float)  # ancienne limite du jour ; la limite est maintenant celle du camion (réglage « limites »)
    # Vides : on garde ceux du même camion les jours précédents.
    depart = db.Column(db.String(5))  # HH:MM
    livreur = db.Column(db.Integer)  # id d'un livreur ; 0 = personne
    trajet = db.Column(db.Text)  # itinéraire calculé (JSON), valable tant que les arrêts ne changent pas
    commandes = db.relationship('Commande', back_populates='camion', order_by='Commande.position', lazy='selectin',
                                cascade='all, delete-orphan')
    extras = db.relationship('Extra', order_by='Extra.id', lazy='selectin', cascade='all, delete-orphan')


class Extra(db.Model):
    """Caisses hors commandes d'un camion : « les + » emportés au cas où, et les retours des magasins."""
    __tablename__ = 'extras'
    id = db.Column(db.Integer, primary_key=True)
    camion_id = db.Column(db.ForeignKey('camions.id', ondelete='CASCADE'), nullable=False, index=True)
    sorte = db.Column(db.String(10), nullable=False)  # plus ou retour
    produit = db.Column(db.String(100), nullable=False)
    caisses = db.Column(db.Float)  # vide : retour noté sans quantité


class Commande(db.Model):
    """La commande d'un magasin. position 1 = livré en premier = chargé en dernier."""
    __tablename__ = 'commandes'
    id = db.Column(db.Integer, primary_key=True)
    camion_id = db.Column(db.ForeignKey('camions.id', ondelete='CASCADE'), nullable=False, index=True)
    magasin = db.Column(db.String(100), nullable=False)
    position = db.Column(db.Integer, nullable=False)
    jour = db.Column(db.String(10), nullable=False, default='', server_default='')  # date de la commande
    note = db.Column(db.String(200), nullable=False, default='', server_default='')
    termine = db.Column(db.Boolean, nullable=False, default=False, server_default=db.text('0'))
    fixe = db.Column(db.Boolean, nullable=False, default=False, server_default=db.text('0'))  # garde sa place au calcul
    livre_a = db.Column(db.String(16))  # heure où le livreur l'a marquée livrée
    camion = db.relationship('Camion', back_populates='commandes')
    lignes = db.relationship('Ligne', back_populates='commande', order_by='Ligne.id', lazy='selectin',
                             cascade='all, delete-orphan')


class Ligne(db.Model):
    __tablename__ = 'lignes'
    id = db.Column(db.Integer, primary_key=True)
    commande_id = db.Column(db.ForeignKey('commandes.id', ondelete='CASCADE'), nullable=False, index=True)
    produit = db.Column(db.String(100), nullable=False)
    quantite = db.Column(db.Float, nullable=False)  # en kg, ou en pièces
    kg_caisse = db.Column(db.Float)  # poids d'une caisse ; vide pour les pièces
    unite = db.Column(db.String(10), nullable=False, default='kg')
    charge = db.Column(db.Boolean, nullable=False, default=False)
    commande = db.relationship('Commande', back_populates='lignes')


class Magasin(db.Model):
    """Carnet des magasins clients."""
    __tablename__ = 'magasins'
    id = db.Column(db.Integer, primary_key=True)
    nom = db.Column(db.String(100), nullable=False)
    telephone = db.Column(db.String(40), nullable=False, default='')
    note = db.Column(db.String(200), nullable=False, default='')
    interlocuteur = db.Column(db.String(100), nullable=False, default='', server_default='')
    dernier_appel = db.Column(db.String(16))  # AAAA-MM-JJ, suivi de THH:MM si l'heure est connue
    adresse = db.Column(db.String(200), nullable=False, default='', server_default='')
    lat = db.Column(db.Float)
    lng = db.Column(db.Float)
    arret = db.Column(db.Integer)  # minutes sur place ; vide = durée par défaut
    jours_appel = db.Column(db.String(5), nullable=False, default='', server_default='')  # « 14 » = lundi et jeudi
    rappel = db.Column(db.String(16))  # AAAA-MM-JJTHH:MM : n'a pas répondu, à rappeler à ce moment


class Passage(db.Model):
    """Historique : une livraison faite, figée au moment où le livreur l'a marquée « livré ».
    Changer ensuite un magasin, un livreur ou un réglage ne modifie pas ce qui a été noté."""
    __tablename__ = 'passages'
    id = db.Column(db.Integer, primary_key=True)
    commande_id = db.Column(db.Integer, unique=True, nullable=False)
    date = db.Column(db.String(10), nullable=False, index=True)
    numero = db.Column(db.Integer, nullable=False)
    camion = db.Column(db.String(60), nullable=False, default='')
    livreur = db.Column(db.String(60), nullable=False, default='')
    depart = db.Column(db.String(5))  # heure de départ du dépôt
    position = db.Column(db.Integer, nullable=False)
    magasin = db.Column(db.String(100), nullable=False)
    adresse = db.Column(db.String(200), nullable=False, default='')
    caisses = db.Column(db.Float, nullable=False, default=0)
    kg = db.Column(db.Float, nullable=False, default=0)
    prevu = db.Column(db.String(5))  # heure d'arrivée prévue par le calcul de la tournée
    livre = db.Column(db.String(5), nullable=False)  # heure d'arrivée : quand le livreur a marqué « livré »
    km = db.Column(db.Float)  # depuis l'arrêt précédent (ou le dépôt)
    route = db.Column(db.Integer)  # minutes de route depuis l'arrêt précédent, marge comprise
    km_tournee = db.Column(db.Float)  # toute la tournée, retour au dépôt compris
    retour_prevu = db.Column(db.String(5))


class Signalement(db.Model):
    """Note d'un livreur sur un magasin (un manque, par exemple) : rappelée à la commande suivante jusqu'à « Réglé »."""
    __tablename__ = 'signalements'
    id = db.Column(db.Integer, primary_key=True)
    commande_id = db.Column(db.Integer, unique=True)  # la livraison concernée ; vide si elle est supprimée ou replanifiée
    magasin = db.Column(db.String(100), nullable=False)
    livreur = db.Column(db.String(60), nullable=False)
    jour = db.Column(db.String(10), nullable=False)
    texte = db.Column(db.String(300), nullable=False)
    regle = db.Column(db.Boolean, nullable=False, default=False)


class Livreur(db.Model):
    """Un livreur ne voit que les tournées des camions qui lui sont confiés."""
    __tablename__ = 'livreurs'
    id = db.Column(db.Integer, primary_key=True)
    nom = db.Column(db.String(60), nullable=False)
    code = db.Column(db.String(64), nullable=False, unique=True)  # empreinte du code d'accès


class Reglage(db.Model):
    __tablename__ = 'reglages'
    cle = db.Column(db.String(50), primary_key=True)
    valeur = db.Column(db.Text, nullable=False)


def limites():
    """Limite de poids de chaque camion, en kg : la même tous les jours."""
    reglage = db.session.get(Reglage, 'limites')
    return {int(n): kg for n, kg in json.loads(reglage.valeur).items()} if reglage else {}


def reprendre_limites():
    """Avant, la limite se choisissait jour par jour : chaque camion garde la dernière choisie."""
    if db.session.get(Reglage, 'limites'):
        return
    trouvees = {}
    for c in Camion.query.filter(Camion.limite.isnot(None), Camion.numero != A_REPARTIR).order_by(Camion.date):
        trouvees[str(c.numero)] = c.limite
    db.session.add(Reglage(cle='limites', valeur=json.dumps(trouvees)))
    db.session.commit()


def ajouter_colonnes():
    """create_all ne complète pas les tables existantes : on ajoute ici les colonnes récentes."""
    for table in db.metadata.sorted_tables:
        presentes = {c[1] for c in db.session.execute(db.text(f'PRAGMA table_info({table.name})'))}
        for colonne in table.columns:
            if colonne.name not in presentes:
                definition = CreateColumn(colonne).compile(dialect=db.engine.dialect)
                db.session.execute(db.text(f'ALTER TABLE {table.name} ADD COLUMN {definition}'))
    db.session.commit()


def creer_camion(jour, numero):
    camion = Camion.query.filter_by(date=jour, numero=numero).first()
    if not camion:
        camion = Camion(date=jour, numero=numero, nom='')
        db.session.add(camion)
        db.session.flush()
    return camion


def centraliser_commandes():
    """Avant, chaque jour avait sa propre liste « à répartir » : on réunit tout dans une seule."""
    for commande in Commande.query.filter_by(jour='').all():
        commande.jour = commande.camion.date
    anciennes = (Commande.query.join(Camion).filter(Camion.numero == A_REPARTIR, Camion.date != '')
                 .order_by(Camion.date, Commande.position).all())
    if anciennes:
        liste = creer_camion('', A_REPARTIR)
        for commande in anciennes:
            commande.position = len(liste.commandes) + 1
            commande.camion = liste
    db.session.commit()


def poids_caisse(produit, choisi=None):
    """Le poids d'une caisse. Hors liste, c'est celui choisi à la saisie, sinon on se fie au nom."""
    for categorie, (kg, noms) in VARIETES.items():
        if produit.casefold() in (n.casefold() for n in noms):
            return GRANDE_CAISSE if categorie == 'Pommes' and choisi == GRANDE_CAISSE else kg
    if choisi in [GRANDE_CAISSE, *(kg for kg, _ in VARIETES.values())]:
        return choisi
    return VARIETES['Poires' if produit.casefold().startswith('poire') else 'Pommes'][0]


def convertir_lignes():
    """Commandes d'avant la saisie en caisses : noms raccourcis et poids des caisses."""
    for ligne in Ligne.query.filter_by(unite='kg', kg_caisse=None).all():
        ancien = ligne.produit
        nom = ANCIENS_NOMS.get(ancien.casefold(), ancien)
        if not any(l is not ligne and l.produit.casefold() == nom.casefold() for l in ligne.commande.lignes):
            ligne.produit = nom
        ligne.kg_caisse = poids_caisse(nom, 3 if ancien.casefold().startswith('poire') else None)
    db.session.commit()


with app.app_context():
    db.create_all()
    ajouter_colonnes()
    centraliser_commandes()
    convertir_lignes()
    reprendre_limites()
    if not Item.query.first():
        db.session.add_all(Item(**p) for p in PRODUITS)
    cle = db.session.get(Reglage, 'secret_key')
    if not cle:
        cle = Reglage(cle='secret_key', valeur=secrets.token_hex(32))
        db.session.add(cle)
    db.session.commit()
    app.secret_key = cle.valeur


# ----------------------
# ACCÈS
# ----------------------

echecs = []  # heures des derniers codes refusés


PAGES_LIVREUR = {'page_livreur', 'tournees_livreur', 'livrer', 'noter_livraison'}


def empreinte(code):
    """Les codes des livreurs sont gardés sous forme d'empreinte : on retrouve le livreur sans stocker son code."""
    return hmac.new(app.secret_key.encode(), code.encode(), 'sha256').hexdigest()


@app.before_request
def verifier_acces():
    g.livreur = None
    if request.endpoint in ('connexion', 'deconnexion', 'static'):
        return None
    code = db.session.get(Reglage, 'code_acces')
    # Changer le code déconnecte toutes les tablettes.
    if code and session.get('acces') == code.valeur[-16:]:
        return None
    livreur = db.session.get(Livreur, session['livreur']) if type(session.get('livreur')) is int else None
    if livreur and session.get('jeton') == livreur.code[-16:]:
        g.livreur = livreur
        if request.endpoint in PAGES_LIVREUR:
            return None
        if request.method == 'GET' and not request.path.startswith('/api/'):
            return redirect(url_for('page_livreur'))
        return jsonify(erreur="Cette page est réservée à l'administrateur."), 403
    if request.method == 'GET' and request.endpoint in ('accueil', 'livraison', 'circuit', 'page_livreur'):
        return redirect(url_for('connexion'))
    return jsonify(erreur='Session expirée, reconnectez-vous.'), 401


@app.route('/connexion', methods=['GET', 'POST'])
def connexion():
    code = db.session.get(Reglage, 'code_acces')
    erreur = None
    if request.method == 'POST':
        saisi = request.form.get('code', '').strip()
        maintenant = time.time()
        echecs[:] = [t for t in echecs if maintenant - t < 300]
        if code is None:
            if len(saisi) < 6:
                erreur = 'Le code doit contenir au moins 6 caractères.'
            elif saisi != request.form.get('code2', '').strip():
                erreur = 'Les deux codes ne sont pas identiques.'
            else:
                code = Reglage(cle='code_acces', valeur=generate_password_hash(saisi))
                db.session.add(code)
                db.session.commit()
        elif len(echecs) >= 20:
            erreur = "Trop d'essais. Réessayez dans 5 minutes."
        elif not check_password_hash(code.valeur, saisi):
            livreur = Livreur.query.filter_by(code=empreinte(saisi)).first() if saisi else None
            if livreur:
                session.clear()
                session.permanent = True
                session.update(livreur=livreur.id, jeton=livreur.code[-16:])
                return redirect(url_for('page_livreur'))
            echecs.append(maintenant)
            erreur = 'Code incorrect.'
        if not erreur:
            session.clear()
            session.permanent = True
            session['acces'] = code.valeur[-16:]
            return redirect(url_for('accueil'))
    return render_template('connexion.html', creation=code is None, erreur=erreur), 400 if erreur else 200


# ----------------------
# PAGES
# ----------------------

@app.get('/')
def accueil():
    return render_template('index.html')


@app.get('/livraison')
def livraison():
    return render_template('livraison.html')


@app.get('/circuit')
def circuit():
    return render_template('circuit.html')


@app.get('/livreur')
def page_livreur():
    return render_template('livreur.html', nom=g.livreur.nom if g.livreur else '')


@app.get('/deconnexion')
def deconnexion():
    session.clear()
    return redirect(url_for('connexion'))


@app.context_processor
def version_fichiers():
    """Force les tablettes à recharger le style et le script après une mise à jour."""
    return {'version': int(max(os.path.getmtime(os.path.join(DOSSIER, 'static', f))
                               for f in ('livraison.css', 'livraison.js', 'itineraire.js', 'circuit.js', 'livreur.js')))}


@app.errorhandler(HTTPException)
def erreur_http(e):
    return jsonify(erreur=e.description), e.code


# ----------------------
# LIVRAISONS
# ----------------------

def corps():
    data = request.get_json()
    if not isinstance(data, dict):
        abort(400, 'Données invalides.')
    return data


def lire_date(valeur):
    try:
        return date.fromisoformat(valeur).isoformat()
    except (TypeError, ValueError):
        abort(400, 'Date invalide.')


def aujourdhui():
    """Le jour en France : l'horloge du serveur est à l'heure universelle."""
    try:
        return datetime.now(ZoneInfo('Europe/Paris')).date().isoformat()
    except ZoneInfoNotFoundError:  # Windows sans la liste des fuseaux : l'heure de l'ordinateur
        return date.today().isoformat()


def lire_nombre(valeur, nom):
    try:
        nombre = float(str(valeur).replace(',', '.').strip())
    except ValueError:
        abort(400, f'{nom} : nombre invalide.')
    if not math.isfinite(nombre) or nombre <= 0:
        abort(400, f'{nom} : la quantité doit être supérieure à 0.')
    return round(nombre, 2)


def lire_texte(valeur, nom, longueur=100):
    texte = ' '.join(str(valeur or '').split())
    if not texte:
        abort(400, f'{nom} manquant.')
    if len(texte) > longueur:
        abort(400, f'{nom} trop long.')
    return texte


def lire_note(valeur, longueur=200):
    return ' '.join(str(valeur or '').split())[:longueur]


def nombre_camions(jour):
    dernier = db.session.execute(db.select(db.func.max(Camion.numero)).filter_by(date=jour)).scalar()
    return max(CAMIONS_PAR_DEFAUT, dernier or 0)


def get_camion(jour, numero):
    if type(numero) is not int or not A_REPARTIR <= numero <= nombre_camions(jour):
        abort(400, "Ce camion n'existe pas ou a été retiré.")
    return creer_camion(jour if numero else '', numero)


def renumeroter(commandes):
    for i, c in enumerate(commandes, 1):
        c.position = i


def get_commande(commande_id):
    commande = db.session.get(Commande, commande_id)
    if not commande:
        abort(404, "Cette commande n'existe plus.")
    return commande


def commandes_json(camion):
    if not camion:
        return []
    return [{
        'id': o.id, 'magasin': o.magasin, 'jour': o.jour, 'position': o.position, 'note': o.note, 'termine': o.termine,
        'lignes': [{'id': l.id, 'produit': l.produit, 'quantite': l.quantite, 'kg_caisse': l.kg_caisse,
                    'unite': l.unite, 'charge': l.charge} for l in o.lignes],
    } for o in sorted(camion.commandes, key=lambda o: o.position)]


def noms_camions(jusque):
    """Les noms donnés aux camions, du plus récent au plus ancien."""
    return Camion.query.filter(Camion.nom != '', Camion.date <= jusque).order_by(Camion.date.desc()).all()


def nom_camion(numero, jour, noms):
    return next((c.nom for c in noms if c.numero == numero and c.date <= jour), '')


def camions_json(jour, existants, noms, poids_max):
    """Les camions d'un jour. Un camion sans nom ce jour-là garde le dernier nom donné avant."""
    numeros = range(1, max([CAMIONS_PAR_DEFAUT, *existants]) + 1)
    return [{
        'numero': n,
        'nom': nom_camion(n, jour, noms),
        'limite': poids_max.get(n),
        'commandes': commandes_json(existants.get(n)),
        'extras': [{'sorte': e.sorte, 'produit': e.produit, 'caisses': e.caisses}
                   for e in existants[n].extras] if n in existants else [],
    } for n in numeros]


def signalements_json():
    """Les notes des livreurs pas encore réglées, la plus récente d'abord."""
    return [{'id': s.id, 'commande': s.commande_id, 'magasin': s.magasin, 'livreur': s.livreur, 'jour': s.jour,
             'texte': s.texte}
            for s in Signalement.query.filter_by(regle=False).order_by(Signalement.jour.desc(), Signalement.id.desc())]


def detacher_signalement(commande):
    """La note reste au magasin, mais ne suit plus cette commande."""
    Signalement.query.filter_by(commande_id=commande.id).update({'commande_id': None})


def journee(jour):
    """Tout ce qu'affiche une tablette : la semaine de ce jour et les commandes à répartir, quelle que soit leur date."""
    lundi = date.fromisoformat(jour)
    lundi -= timedelta(days=lundi.weekday())
    semaine = {(lundi + timedelta(days=i)).isoformat(): {} for i in range(7)}
    for c in Camion.query.filter(Camion.date.in_(semaine), Camion.numero != A_REPARTIR):
        semaine[c.date][c.numero] = c
    noms, poids_max = noms_camions(max(semaine)), limites()
    return {
        'date': jour,
        'par_defaut': CAMIONS_PAR_DEFAUT,
        'a_repartir': commandes_json(Camion.query.filter_by(date='', numero=A_REPARTIR).first()),
        'jours': {j: camions_json(j, existants, noms, poids_max) for j, existants in semaine.items()},
        'magasins': [{'id': m.id, 'nom': m.nom, 'interlocuteur': m.interlocuteur, 'telephone': m.telephone,
                      'note': m.note, 'dernier_appel': m.dernier_appel, 'adresse': m.adresse,
                      'jours_appel': m.jours_appel, 'rappel': m.rappel, 'lat': m.lat, 'lng': m.lng}
                     for m in sorted(Magasin.query, key=lambda m: m.nom.casefold())],
        'signalements': signalements_json(),
        'secteurs': (db.session.get(Reglage, 'secteurs') or Reglage(valeur='')).valeur,
    }


def valider(jour):
    """Enregistre, puis renvoie la semaine affichée par la tablette (?jour=) ou, à défaut, celle de ce jour."""
    jour = lire_date(request.args.get('jour') or jour)
    db.session.commit()
    return jsonify(journee(jour))


def jour_de(commande):
    return commande.camion.date or commande.jour


@app.get('/api/livraisons/<jour>')
def lire_journee(jour):
    return jsonify(journee(lire_date(jour)))


@app.get('/api/catalogue')
def catalogue():
    magasins = db.session.execute(db.select(Commande.magasin).distinct().order_by(Commande.magasin)).scalars()
    return jsonify(magasins=list(magasins),
                   produits=[{'nom': nom, 'categorie': categorie, 'kg_caisse': kg,
                              'kg_grande': GRANDE_CAISSE if categorie == 'Pommes' else None}
                             for categorie, (kg, noms) in VARIETES.items() for nom in noms])


def verifier_termine(commande):
    """Une commande qui n'est plus entièrement chargée redevient en cours."""
    if not all(l.charge for l in commande.lignes):
        commande.termine = False


def enregistrer_commande(commande, data):
    """Crée (commande=None) ou modifie une commande."""
    nouvelle = commande is None
    jour = lire_date(data.get('date'))
    magasin = lire_texte(data.get('magasin'), 'Nom du magasin')
    brutes = data.get('lignes')
    if not isinstance(brutes, list) or not brutes:
        abort(400, 'Ajoutez au moins un produit avec sa quantité.')
    lignes, vus = [], set()
    for b in brutes:
        if not isinstance(b, dict):
            abort(400, 'Données invalides.')
        produit = lire_texte(b.get('produit'), 'Nom du produit')
        produit = ANCIENS_NOMS.get(produit.casefold(), produit)
        unite = 'pièces' if b.get('unite') == 'pièces' else 'kg'
        caisse = poids_caisse(produit, b.get('kg_caisse')) if unite == 'kg' else None
        # La même variété peut être commandée à la fois en caisses normales et en grandes caisses.
        cle = produit.casefold(), caisse == GRANDE_CAISSE
        if cle in vus:
            abort(400, f'{produit} est présent deux fois.')
        vus.add(cle)
        lignes.append((produit, lire_nombre(b.get('quantite'), produit), unite, caisse))

    position = data.get('position')
    if 'camion' in data:
        camion = get_camion(jour, data['camion'])
    elif commande:
        # Modifier une commande ne change ni son camion ni sa place.
        camion, position = commande.camion, commande.position
    else:
        camion = get_camion(jour, A_REPARTIR)

    if not commande or commande.jour != jour or commande.magasin.casefold() != magasin.casefold():
        for autre in Commande.query.filter_by(jour=jour):
            if autre is not commande and autre.magasin.casefold() == magasin.casefold():
                doublon = dict(commande_id=autre.id, livraison=autre.camion.date)
                db.session.rollback()
                return jsonify(erreur=f'{magasin} a déjà une commande à cette date.', **doublon), 409

    ancien = commande.camion if commande else None
    if commande is None:
        commande = Commande()
    deja = {} if ancien is not camion else {
        (l.produit, l.quantite, l.unite, l.kg_caisse): l.charge for l in commande.lignes}

    commande.magasin, commande.jour = magasin, jour
    if 'note' in data:
        commande.note = lire_note(data['note'])
    # Une ligne dont la quantité change doit être recontrôlée : elle redevient « à charger ».
    commande.lignes = [Ligne(produit=p, quantite=q, unite=u, kg_caisse=k, charge=deja.get((p, q, u, k), False))
                       for p, q, u, k in lignes]
    verifier_termine(commande)

    ordre = [c for c in camion.commandes if c is not commande]
    if not isinstance(position, int) or isinstance(position, bool):
        position = len(ordre) + 1
    ordre.insert(max(0, position - 1), commande)
    renumeroter(ordre)
    commande.camion = camion
    db.session.add(commande)
    if ancien is not None and ancien is not camion:
        renumeroter(sorted((c for c in ancien.commandes if c is not commande), key=lambda c: c.position))
    if data.get('appel') or nouvelle:
        for m in Magasin.query:
            if m.nom.casefold() == magasin.casefold():
                m.rappel = None  # il a commandé : plus besoin de le rappeler
                if data.get('appel'):  # commande prise au téléphone depuis la liste des magasins
                    m.dernier_appel = lire_appel(data['appel'])
    return valider(jour)


@app.post('/api/commandes')
def creer_commande():
    return enregistrer_commande(None, corps())


@app.put('/api/commandes/<int:commande_id>')
def modifier_commande(commande_id):
    return enregistrer_commande(get_commande(commande_id), corps())


@app.delete('/api/commandes/<int:commande_id>')
def supprimer_commande(commande_id):
    commande = get_commande(commande_id)
    camion, jour = commande.camion, jour_de(commande)
    detacher_signalement(commande)
    camion.commandes.remove(commande)
    renumeroter(camion.commandes)
    return valider(jour)


@app.put('/api/repartition')
def repartir():
    """Place une ou plusieurs commandes à la fin d'un camion (0 = à répartir), quel que soit leur jour."""
    data = corps()
    jour, ids = lire_date(data.get('jour')), data.get('ids')
    if not isinstance(ids, list) or not ids or not all(type(i) is int for i in ids):
        abort(400, 'Choisissez au moins une commande.')
    camion = get_camion(jour, data.get('camion'))
    for commande in [get_commande(i) for i in ids]:
        ancien = commande.camion
        if camion is ancien:
            continue
        detacher_signalement(commande)
        restantes = [c for c in ancien.commandes if c is not commande]
        commande.position = len(camion.commandes) + 1
        commande.camion = camion
        renumeroter(restantes)
        for ligne in commande.lignes:  # ce qui était dans l'autre camion est à recharger
            ligne.charge = False
        commande.termine = commande.fixe = False
        commande.livre_a = None
    return valider(jour)


@app.put('/api/commandes/<int:commande_id>/charge')
def charger_commande(commande_id):
    commande = get_commande(commande_id)
    charge = corps().get('charge') is True
    for ligne in commande.lignes:
        ligne.charge = charge
    verifier_termine(commande)
    return valider(jour_de(commande))


@app.put('/api/commandes/<int:commande_id>/note')
def noter_commande(commande_id):
    commande = get_commande(commande_id)
    commande.note = lire_note(corps().get('note'))
    return valider(jour_de(commande))


@app.put('/api/commandes/<int:commande_id>/rouvrir')
def rouvrir_commande(commande_id):
    commande = get_commande(commande_id)
    commande.termine = False
    return valider(jour_de(commande))


@app.put('/api/camions/<jour>/<int:numero>/termine')
def terminer_camion(jour, numero):
    """Retire les magasins d'un camion chargé des commandes en cours, sans rien effacer."""
    camion = get_camion(lire_date(jour), numero)
    termine = corps().get('termine') is True
    if termine and not all(l.charge for o in camion.commandes for l in o.lignes):
        abort(409, "Ce camion n'est pas entièrement chargé.")
    for commande in camion.commandes:
        commande.termine = termine
    return valider(camion.date)


@app.put('/api/lignes/<int:ligne_id>/charge')
def charger_ligne(ligne_id):
    ligne = db.session.get(Ligne, ligne_id)
    if not ligne:
        abort(404, 'Cette commande vient d’être modifiée. Vérifiez la ligne.')
    ligne.charge = corps().get('charge') is True
    verifier_termine(ligne.commande)
    return valider(jour_de(ligne.commande))


@app.post('/api/camions/<jour>')
def ajouter_camion(jour):
    jour = lire_date(jour)
    creer_camion(jour, nombre_camions(jour) + 1)
    return valider(jour)


@app.delete('/api/camions/<jour>/<int:numero>')
def retirer_camion(jour, numero):
    """Seul le dernier camion ajouté, s'il est vide, peut être retiré : les numéros ne bougent pas."""
    camion = get_camion(lire_date(jour), numero)
    if numero <= CAMIONS_PAR_DEFAUT or numero != nombre_camions(camion.date):
        abort(409, 'Seul le dernier camion ajouté peut être retiré.')
    if camion.commandes:
        abort(409, 'Ce camion contient des commandes : déplacez-les ou supprimez-les avant.')
    if camion.extras:
        abort(409, 'Ce camion contient des caisses en plus ou des retours : enlevez-les avant.')
    db.session.delete(camion)
    return valider(jour)


@app.put('/api/camions/<jour>/<int:numero>')
def regler_camion(jour, numero):
    data = corps()
    camion = get_camion(lire_date(jour), numero)
    if 'nom' in data:
        camion.nom = lire_note(data['nom'], 60) or f'Camion {numero}'
    if 'limite' in data:
        # Une fois choisie, la limite d'un camion ne change plus.
        poids_max = limites()
        if numero in poids_max:
            abort(409, f'La limite de ce camion est déjà fixée à {poids_max[numero]:g} kg.')
        if data['limite'] in (None, ''):
            abort(400, 'Indiquez la limite de poids.')
        poids_max[numero] = lire_nombre(data['limite'], 'Limite de poids')
        regler('limites', json.dumps({str(n): kg for n, kg in poids_max.items()}))
    return valider(camion.date)


@app.put('/api/camions/<jour>/<int:numero>/extras')
def regler_extra(jour, numero):
    """Fixe le nombre de caisses d'une variété dans « les + » ou les retours. 0 l'enlève."""
    data = corps()
    sorte, produit, caisses = data.get('sorte'), lire_texte(data.get('produit'), 'Nom du produit'), data.get('caisses')
    if sorte not in ('plus', 'retour') or numero == A_REPARTIR:
        abort(400, 'Données invalides.')
    if caisses is None and sorte == 'plus':
        abort(400, 'Indiquez le nombre de caisses.')
    camion = get_camion(lire_date(jour), numero)
    extra = next((e for e in camion.extras if e.sorte == sorte and e.produit.casefold() == produit.casefold()), None)
    if caisses == 0:
        if extra:
            camion.extras.remove(extra)
    else:
        nombre = None if caisses is None else lire_nombre(caisses, produit)
        if not extra:
            extra = Extra(sorte=sorte, produit=produit)
            camion.extras.append(extra)
        extra.caisses = nombre
    return valider(camion.date)


# ----------------------
# CARNET DES MAGASINS
# ----------------------

def jour_affiche():
    return lire_date(request.args.get('jour'))


def get_magasin(magasin_id):
    magasin = db.session.get(Magasin, magasin_id)
    if not magasin:
        abort(404, "Ce magasin n'est plus dans la liste.")
    return magasin


def lire_appel(valeur):
    if valeur in (None, ''):
        return None
    try:
        moment = datetime.fromisoformat(valeur)
    except (TypeError, ValueError):
        abort(400, "Date d'appel invalide.")
    return moment.strftime('%Y-%m-%d' if len(valeur) == 10 else '%Y-%m-%dT%H:%M')


def remplir_magasin(magasin, data):
    if 'nom' in data:
        nom = lire_texte(data['nom'], 'Nom du magasin')
        if any(m.id != magasin.id and m.nom.casefold() == nom.casefold() for m in Magasin.query):
            abort(409, f'{nom} est déjà dans la liste.')
        if magasin.id and magasin.nom != nom:
            # Corriger un nom corrige aussi ses commandes.
            for commande in Commande.query:
                if commande.magasin.casefold() == magasin.nom.casefold():
                    commande.magasin = nom
            for s in Signalement.query:
                if s.magasin.casefold() == magasin.nom.casefold():
                    s.magasin = nom
        magasin.nom = nom
    if 'telephone' in data:
        magasin.telephone = lire_note(data['telephone'], 40)
    if 'note' in data:
        magasin.note = lire_note(data['note'])
    if 'interlocuteur' in data:
        magasin.interlocuteur = lire_note(data['interlocuteur'], 100)
    if 'dernier_appel' in data:
        magasin.dernier_appel = lire_appel(data['dernier_appel'])
    if 'rappel' in data:
        rappel = lire_appel(data['rappel'])
        if rappel and len(rappel) == 10:
            abort(400, "Indiquez aussi l'heure du rappel.")
        magasin.rappel = rappel
    if 'jours_appel' in data:
        jours = data['jours_appel']
        if not isinstance(jours, str) or not set(jours) <= set('12345'):
            abort(400, "Jours d'appel invalides.")
        magasin.jours_appel = ''.join(sorted(set(jours)))
    if 'adresse' in data:
        adresse = lire_note(data['adresse'])
        if adresse != magasin.adresse:  # une nouvelle adresse est à replacer sur la carte
            magasin.lat = magasin.lng = None
        magasin.adresse = adresse
    if 'lat' in data or 'lng' in data:
        magasin.lat, magasin.lng = lire_position(data)
    if 'arret' in data:
        magasin.arret = lire_minutes(data['arret'], "Temps d'arrêt", vide=True)


def lire_position(data):
    """Latitude et longitude, ou les deux vides."""
    lat, lng = data.get('lat'), data.get('lng')
    if lat is None and lng is None:
        return None, None
    if not all(type(x) in (int, float) and math.isfinite(x) for x in (lat, lng)) or abs(lat) > 90 or abs(lng) > 180:
        abort(400, 'Position invalide.')
    return round(lat, 6), round(lng, 6)


def lire_minutes(valeur, nom, vide=False, maxi=600):
    if vide and valeur in (None, ''):
        return None
    try:
        minutes = int(str(valeur).strip())
    except ValueError:
        abort(400, f'{nom} : indiquez un nombre de minutes.')
    if not 0 <= minutes <= maxi:
        abort(400, f'{nom} : nombre hors limites.')
    return minutes


@app.get('/api/historique')
def historique():
    """Les dernières commandes d'un magasin, la plus récente d'abord."""
    nom = lire_texte(request.args.get('magasin'), 'Nom du magasin')
    noms = [n for n in db.session.execute(db.select(Commande.magasin).distinct()).scalars()
            if n.casefold() == nom.casefold()]
    liste = Commande.query.filter(Commande.magasin.in_(noms)).order_by(Commande.jour.desc(), Commande.id.desc())
    return jsonify([{
        'id': o.id, 'jour': o.jour, 'livraison': o.camion.date, 'note': o.note,
        'lignes': [{'produit': l.produit, 'quantite': l.quantite, 'unite': l.unite, 'kg_caisse': l.kg_caisse}
                   for l in o.lignes],
    } for o in liste.limit(30)])


@app.post('/api/magasins')
def ajouter_magasin():
    jour, data, magasin = jour_affiche(), corps(), Magasin()
    remplir_magasin(magasin, {'nom': '', **data})
    db.session.add(magasin)
    return valider(jour)


@app.put('/api/magasins/<int:magasin_id>')
def modifier_magasin(magasin_id):
    jour = jour_affiche()
    remplir_magasin(get_magasin(magasin_id), corps())
    return valider(jour)


@app.put('/api/signalements/<int:signalement_id>/regle')
def regler_signalement(signalement_id):
    """Le bureau a tenu compte de la note du livreur : elle n'est plus rappelée."""
    signalement = db.session.get(Signalement, signalement_id)
    if signalement:
        signalement.regle = True
    return valider(jour_affiche())


@app.put('/api/secteurs')
def modifier_secteurs():
    """Légende des secteurs de livraison : un texte libre, une ligne par secteur."""
    texte = corps().get('texte')
    if not isinstance(texte, str):
        abort(400, 'Données invalides.')
    lignes = [' '.join(l.split())[:200] for l in texte.splitlines()]
    regler('secteurs', '\n'.join(l for l in lignes if l)[:5000])
    return valider(jour_affiche())


@app.delete('/api/magasins/<int:magasin_id>')
def supprimer_magasin(magasin_id):
    """Retire le magasin du carnet. Ses commandes restent."""
    jour = jour_affiche()
    db.session.delete(get_magasin(magasin_id))
    return valider(jour)


# ----------------------
# CIRCUIT : itinéraire de chaque camion
# ----------------------
# Les calculs de trajets se font dans le navigateur (service gratuit OSRM) ;
# le serveur garde le résultat tant que les arrêts ne changent pas.

ARRET_DEFAUT, MARGE_DEFAUT = 15, 10  # minutes passées par magasin ; % ajouté aux temps de route
HEURE = re.compile(r'([01]\d|2[0-3]):[0-5]\d')


def reglages_circuit():
    r = {x.cle: x.valeur for x in Reglage.query.filter(Reglage.cle.in_(('depot', 'arret', 'marge')))}
    return {'depot': json.loads(r['depot']) if 'depot' in r else None,
            'arret': int(r.get('arret', ARRET_DEFAUT)), 'marge': int(r.get('marge', MARGE_DEFAUT))}


def regler(cle, valeur):
    reglage = db.session.get(Reglage, cle) or Reglage(cle=cle)
    reglage.valeur = str(valeur)
    db.session.add(reglage)


def herites(colonne, jusque):
    """Les camions où ce réglage a été choisi, du plus récent au plus ancien."""
    return (Camion.query.filter(colonne.isnot(None), Camion.date <= jusque, Camion.numero != A_REPARTIR)
            .order_by(Camion.date.desc()).all())


def herite(liste, attribut, numero, jour):
    """Le réglage du camion ce jour-là, sinon le dernier choisi avant pour le même camion."""
    return next((getattr(c, attribut) for c in liste if c.numero == numero and c.date <= jour), None)


def heritage(jusque):
    return {'noms': noms_camions(jusque), 'departs': herites(Camion.depart, jusque),
            'livreurs': herites(Camion.livreur, jusque)}


def lieux():
    return {m.nom.casefold(): m for m in Magasin.query}


def lieu_json(m):
    return {'id': m.id, 'nom': m.nom, 'adresse': m.adresse, 'lat': m.lat, 'lng': m.lng, 'arret': m.arret,
            'telephone': m.telephone, 'interlocuteur': m.interlocuteur}


def cle_trajet(depot, arrets):
    """Les points du trajet au format du calculateur : dépôt, magasins placés sur la carte, retour au dépôt."""
    places = [m for m in arrets if m and m.lat is not None]
    if not depot or not places:
        return None
    d = f'{depot["lng"]:.5f},{depot["lat"]:.5f}'
    return ';'.join([d, *(f'{m.lng:.5f},{m.lat:.5f}' for m in places), d])


def tournee_json(camion, numero, jour, mags, reglages, her):
    commandes = sorted(camion.commandes, key=lambda o: o.position) if camion else []
    arrets = [mags.get(o.magasin.casefold()) for o in commandes]
    cle = cle_trajet(reglages['depot'], arrets)
    trajet = json.loads(camion.trajet) if camion and camion.trajet else None
    return {
        'numero': numero,
        'nom': nom_camion(numero, jour, her['noms']),
        'depart': herite(her['departs'], 'depart', numero, jour),
        'livreur': herite(her['livreurs'], 'livreur', numero, jour) or None,
        'cle': cle,
        'trajet': trajet if trajet and trajet.get('cle') == cle else None,
        'commandes': [{
            'id': o.id, 'magasin': o.magasin, 'position': o.position, 'termine': o.termine, 'fixe': o.fixe,
            'livre_a': o.livre_a, 'note': o.note, 'lieu': lieu_json(m) if m else None,
            'lignes': [{'produit': l.produit, 'quantite': l.quantite, 'kg_caisse': l.kg_caisse, 'unite': l.unite,
                        'charge': l.charge} for l in o.lignes],
        } for o, m in zip(commandes, arrets)],
    }


def circuit_json(jour):
    lundi = date.fromisoformat(jour)
    lundi -= timedelta(days=lundi.weekday())
    semaine = [(lundi + timedelta(days=i)).isoformat() for i in range(7)]
    compte = dict(db.session.execute(
        db.select(Camion.date, db.func.count(Commande.id)).select_from(Camion).join(Commande)
        .filter(Camion.date.in_(semaine), Camion.numero != A_REPARTIR).group_by(Camion.date)).all())
    existants = {c.numero: c for c in Camion.query.filter_by(date=jour) if c.numero != A_REPARTIR}
    reglages, mags, her = reglages_circuit(), lieux(), heritage(jour)
    return {
        'date': jour,
        'semaine': {j: compte.get(j, 0) for j in semaine},
        **reglages,
        'livreurs': [{'id': l.id, 'nom': l.nom} for l in sorted(Livreur.query, key=lambda l: l.nom.casefold())],
        'camions': [tournee_json(existants.get(n), n, jour, mags, reglages, her)
                    for n in range(1, max([CAMIONS_PAR_DEFAUT, *existants]) + 1)],
        'magasins': [lieu_json(m) for m in sorted(mags.values(), key=lambda m: m.nom.casefold())],
    }


def circuit_valide(jour, **plus):
    db.session.commit()
    return jsonify({**circuit_json(jour), **plus})


def jour_circuit():
    return lire_date(request.args.get('jour'))


@app.get('/api/circuit/<jour>')
def lire_circuit(jour):
    return jsonify(circuit_json(lire_date(jour)))


def camion_circuit(jour, numero):
    if numero == A_REPARTIR:
        abort(400, "Ce camion n'existe pas.")
    return get_camion(jour, numero)


@app.put('/api/circuit/<jour>/<int:numero>')
def regler_tournee(jour, numero):
    """Heure de départ et livreur. Les jours suivants les reprennent tant qu'on ne les change pas."""
    jour, data = lire_date(jour), corps()
    camion = camion_circuit(jour, numero)
    if 'depart' in data:
        if not isinstance(data['depart'], str) or not HEURE.fullmatch(data['depart']):
            abort(400, 'Heure de départ invalide.')
        camion.depart = data['depart']
    if 'livreur' in data:
        livreur = data['livreur']
        if livreur not in (0, None) and not (type(livreur) is int and db.session.get(Livreur, livreur)):
            abort(400, "Ce livreur n'existe plus.")
        camion.livreur = livreur or 0
    return circuit_valide(jour)


@app.put('/api/circuit/<jour>/<int:numero>/ordre')
def ordonner_tournee(jour, numero):
    jour = lire_date(jour)
    camion = camion_circuit(jour, numero)
    par_id = {c.id: c for c in camion.commandes}
    ids = corps().get('ids')
    if not isinstance(ids, list) or sorted(ids, key=str) != sorted(par_id, key=str):
        abort(409, 'La liste des magasins vient de changer. Réessayez.')
    renumeroter([par_id[i] for i in ids])
    return circuit_valide(jour)


@app.put('/api/circuit/<jour>/<int:numero>/trajet')
def garder_trajet(jour, numero):
    jour, data = lire_date(jour), corps()
    camion = camion_circuit(jour, numero)
    mags = lieux()
    cle = cle_trajet(reglages_circuit()['depot'],
                     [mags.get(o.magasin.casefold()) for o in sorted(camion.commandes, key=lambda o: o.position)])
    if not cle or data.get('cle') != cle:
        abort(409, "Les arrêts viennent de changer : l'itinéraire va être recalculé.")
    n = cle.count(';')
    legs, distances, geometrie = data.get('legs'), data.get('distances'), data.get('geometrie')

    def nombres(liste):
        return isinstance(liste, list) and len(liste) == n and all(
            type(x) in (int, float) and math.isfinite(x) and 0 <= x < 1e7 for x in liste)
    if not nombres(legs) or not nombres(distances) or not isinstance(geometrie, str) or len(geometrie) > 400_000:
        abort(400, 'Itinéraire invalide.')
    camion.trajet = json.dumps({'cle': cle, 'legs': [round(x) for x in legs],
                                'distances': [round(x) for x in distances], 'geometrie': geometrie})
    return circuit_valide(jour)


@app.put('/api/circuit/commandes/<int:commande_id>/fixe')
def fixer_arret(commande_id):
    """Un magasin fixé garde sa place quand on recalcule le meilleur ordre."""
    commande = get_commande(commande_id)
    commande.fixe = corps().get('fixe') is True
    return circuit_valide(jour_circuit())


@app.put('/api/circuit/reglages')
def regler_circuit():
    data = corps()
    if 'depot' in data:
        depot = data['depot']
        if not isinstance(depot, dict):
            abort(400, 'Données invalides.')
        lat, lng = lire_position(depot)
        if lat is None:
            abort(400, 'Choisissez une adresse dans la liste.')
        regler('depot', json.dumps({'adresse': lire_note(depot.get('adresse')), 'lat': lat, 'lng': lng}))
    if 'arret' in data:
        regler('arret', lire_minutes(data['arret'], "Temps d'arrêt", maxi=240))
    if 'marge' in data:
        regler('marge', lire_minutes(data['marge'], 'Marge', maxi=200))
    return circuit_valide(jour_circuit())


@app.put('/api/circuit/magasin')
def placer_magasin():
    """Adresse et position d'un magasin, ajouté à la liste s'il n'y est pas encore."""
    data = corps()
    nom = lire_texte(data.get('nom'), 'Nom du magasin')
    magasin = next((m for m in Magasin.query if m.nom.casefold() == nom.casefold()), None)
    if not magasin:
        magasin = Magasin(nom=nom, telephone='', note='')
        db.session.add(magasin)
    remplir_magasin(magasin, {k: data[k] for k in ('adresse', 'lat', 'lng', 'arret') if k in data})
    return circuit_valide(jour_circuit())


# ----------------------
# LIVREURS
# ----------------------

def nouveau_code(valeur):
    """Le code choisi, ou un code de 6 chiffres. Chaque code doit être unique, et différent du code administrateur."""
    admin = db.session.get(Reglage, 'code_acces')
    pris = lambda c: (admin and check_password_hash(admin.valeur, c)) or Livreur.query.filter_by(code=empreinte(c)).first()
    code = str(valeur or '').strip()
    if not code:
        code = f'{secrets.randbelow(10 ** 6):06d}'
        while pris(code):
            code = f'{secrets.randbelow(10 ** 6):06d}'
        return code
    if not 6 <= len(code) <= 40:
        abort(400, 'Le code doit contenir au moins 6 caractères.')
    if pris(code):
        abort(409, 'Ce code est déjà utilisé. Choisissez-en un autre.')
    return code


def get_livreur(livreur_id):
    livreur = db.session.get(Livreur, livreur_id)
    if not livreur:
        abort(404, "Ce livreur n'existe plus.")
    return livreur


@app.post('/api/livreurs')
def ajouter_livreur():
    data = corps()
    nom = lire_texte(data.get('nom'), 'Nom du livreur', 60)
    code = nouveau_code(data.get('code'))
    db.session.add(Livreur(nom=nom, code=empreinte(code)))
    return circuit_valide(jour_circuit(), code=code)


@app.put('/api/livreurs/<int:livreur_id>')
def modifier_livreur(livreur_id):
    """Renomme, ou donne un nouveau code : l'ancien ne marche plus et le livreur est déconnecté."""
    livreur, data, plus = get_livreur(livreur_id), corps(), {}
    if 'nom' in data:
        livreur.nom = lire_texte(data['nom'], 'Nom du livreur', 60)
    if 'code' in data:
        plus['code'] = nouveau_code(data['code'])
        livreur.code = empreinte(plus['code'])
    return circuit_valide(jour_circuit(), **plus)


@app.delete('/api/livreurs/<int:livreur_id>')
def supprimer_livreur(livreur_id):
    livreur = get_livreur(livreur_id)
    Camion.query.filter_by(livreur=livreur.id).update({'livreur': 0})
    db.session.delete(livreur)
    return circuit_valide(jour_circuit())


def livreur_de(camion):
    return herite(herites(Camion.livreur, camion.date), 'livreur', camion.numero, camion.date) or None


@app.get('/api/livreur')
def tournees_livreur():
    """Les tournées confiées au livreur connecté, d'aujourd'hui à 6 jours plus tard."""
    depuis = aujourdhui()
    jusque = (date.fromisoformat(depuis) + timedelta(days=6)).isoformat()
    reglages, mags, her = reglages_circuit(), lieux(), heritage(jusque)
    camions = (Camion.query.filter(Camion.date.between(depuis, jusque), Camion.numero != A_REPARTIR)
               .order_by(Camion.date, Camion.numero))
    tournees = [{**tournee_json(c, c.numero, c.date, mags, reglages, her), 'date': c.date}
                for c in camions if c.commandes and herite(her['livreurs'], 'livreur', c.numero, c.date) == g.livreur.id]
    ids = [o['id'] for t in tournees for o in t['commandes']]
    notees = {s.commande_id: s for s in Signalement.query.filter(Signalement.commande_id.in_(ids))}
    ouverts = signalements_json()
    for o in (o for t in tournees for o in t['commandes']):
        s = notees.get(o['id'])
        o['signalement'] = {'texte': s.texte, 'livreur': s.livreur} if s else None
        o['anciens'] = [x for x in ouverts
                        if x['commande'] != o['id'] and x['magasin'].casefold() == o['magasin'].casefold()]
    return jsonify(nom=g.livreur.nom, aujourdhui=depuis, **reglages, tournees=tournees)


def commande_du_jour(commande_id):
    """La commande, si elle est dans la tournée d'aujourd'hui du livreur connecté."""
    commande = get_commande(commande_id)
    if commande.camion.numero == A_REPARTIR or livreur_de(commande.camion) != g.livreur.id:
        abort(403, "Ce magasin n'est plus dans votre tournée.")
    if commande.camion.date != aujourdhui():
        abort(403, "Cette tournée n'est pas celle d'aujourd'hui.")
    return commande


@app.put('/api/livreur/note/<int:commande_id>')
def noter_livraison(commande_id):
    """Une seule note par livraison : le livreur peut la corriger, ou l'effacer en la vidant."""
    commande, texte = commande_du_jour(commande_id), lire_note(corps().get('texte'), 300)
    note = Signalement.query.filter_by(commande_id=commande.id).first()
    if not texte:
        if note:
            db.session.delete(note)
    elif not note or note.texte != texte:
        note = note or Signalement(commande_id=commande.id)
        note.magasin, note.livreur, note.jour = commande.magasin, g.livreur.nom, commande.camion.date
        note.texte, note.regle = texte, False
        db.session.add(note)
    db.session.commit()
    return tournees_livreur()


@app.put('/api/livreur/livre/<int:commande_id>')
def livrer(commande_id):
    commande, data = commande_du_jour(commande_id), corps()
    commande.livre_a = lire_appel(data.get('heure')) if data.get('livre') is True else None
    Passage.query.filter_by(commande_id=commande.id).delete()
    if commande.livre_a:
        archiver(commande, g.livreur.nom)
    db.session.commit()
    return tournees_livreur()


# ----------------------
# HISTORIQUE DES TOURNÉES
# ----------------------

def en_heure(minutes):
    minutes = round(minutes) % (24 * 60)
    return f'{minutes // 60:02d}:{minutes % 60:02d}'


def plan_tournee(camion, reglages, mags, depart):
    """Heures prévues comme sur l'écran Circuit, sans tenir compte des livraisons déjà faites.
    Renvoie {commande_id: (arrivée en minutes, mètres, minutes de route)}, l'heure de retour et les km, ou None."""
    commandes = sorted(camion.commandes, key=lambda o: o.position)
    arrets = [mags.get(o.magasin.casefold()) for o in commandes]
    trajet = json.loads(camion.trajet) if camion.trajet else None
    if not depart or not trajet or trajet.get('cle') != cle_trajet(reglages['depot'], arrets):
        return None
    marge, legs, distances = 1 + reglages['marge'] / 100, trajet['legs'], trajet['distances']
    h, m = map(int, depart.split(':'))
    temps, i, prevus = h * 60 + m, 0, {}
    for o, lieu in zip(commandes, arrets):
        if not lieu or lieu.lat is None:
            continue
        route = legs[i] / 60 * marge
        prevus[o.id] = (temps + route, distances[i], route)
        temps += route + (lieu.arret if lieu.arret is not None else reglages['arret'])
        i += 1
    return prevus, temps + legs[i] / 60 * marge, sum(distances) / 1000


def archiver(commande, livreur, reglages=None, mags=None):
    """Note la livraison dans l'historique, avec tout ce qu'il faut pour la retrouver plus tard."""
    camion = commande.camion
    reglages, mags = reglages or reglages_circuit(), mags if mags is not None else lieux()
    her = heritage(camion.date)
    depart = herite(her['departs'], 'depart', camion.numero, camion.date)
    plan = plan_tournee(camion, reglages, mags, depart)
    prevu = plan and plan[0].get(commande.id)
    lieu = mags.get(commande.magasin.casefold())
    db.session.add(Passage(
        commande_id=commande.id, date=camion.date, numero=camion.numero,
        camion=nom_camion(camion.numero, camion.date, her['noms']) or f'Camion {camion.numero}',
        livreur=livreur or '', depart=depart, position=commande.position, magasin=commande.magasin,
        adresse=lieu.adresse if lieu else '',
        caisses=round(sum(l.quantite / l.kg_caisse for l in commande.lignes if l.kg_caisse), 2),
        kg=round(sum(l.quantite for l in commande.lignes if l.unite == 'kg'), 2),
        prevu=en_heure(prevu[0]) if prevu else None, livre=commande.livre_a[11:16],
        km=round(prevu[1] / 1000, 1) if prevu else None, route=round(prevu[2]) if prevu else None,
        km_tournee=round(plan[2], 1) if plan else None, retour_prevu=en_heure(plan[1]) if plan else None))


def completer_historique():
    """Livraisons marquées avant que l'historique existe : on les note maintenant."""
    notees = {p.commande_id for p in Passage.query.with_entities(Passage.commande_id)}
    manquantes = [o for o in Commande.query.filter(Commande.livre_a.isnot(None)) if o.id not in notees]
    if manquantes:
        reglages, mags, noms = reglages_circuit(), lieux(), {l.id: l.nom for l in Livreur.query}
        for o in manquantes:
            archiver(o, noms.get(livreur_de(o.camion), ''), reglages, mags)
        db.session.commit()


def minutes(heure):
    return int(heure[:2]) * 60 + int(heure[3:5]) if heure else None


def historique_tournees(du, au):
    """Les livraisons faites entre deux dates, regroupées par tournée (un camion, un jour)."""
    completer_historique()
    passages = (Passage.query.filter(Passage.date.between(du, au))
                .order_by(Passage.date.desc(), Passage.numero, Passage.position).all())
    tournees = {}
    for p in passages:
        tournees.setdefault((p.date, p.numero), []).append(p)
    camions = {(c.date, c.numero): c for c in Camion.query.filter(Camion.date.between(du, au), Camion.numero != A_REPARTIR)}
    resultat = []
    for (jour, numero), ps in tournees.items():
        camion = camions.get((jour, numero))
        ps.sort(key=lambda p: p.livre)
        dernier = ps[-1]
        ecarts = [minutes(p.livre) - minutes(p.prevu) for p in ps if p.prevu]
        resultat.append({
            'date': jour, 'numero': numero, 'camion': dernier.camion, 'livreur': dernier.livreur,
            'depart': dernier.depart, 'livres': len(ps), 'premiere': ps[0].livre, 'derniere': dernier.livre,
            # Du départ du dépôt jusqu'à la dernière livraison notée.
            'duree': minutes(dernier.livre) - minutes(dernier.depart) if dernier.depart else None,
            'km': dernier.km_tournee, 'retour_prevu': dernier.retour_prevu,
            'ecart': round(sum(ecarts) / len(ecarts)) if ecarts else None,
            'caisses': round(sum(p.caisses for p in ps), 2), 'kg': round(sum(p.kg for p in ps), 2),
            'extras': [{'sorte': e.sorte, 'produit': e.produit, 'caisses': e.caisses} for e in camion.extras] if camion else [],
            'arrets': [{'position': p.position, 'magasin': p.magasin, 'adresse': p.adresse, 'caisses': p.caisses,
                        'kg': p.kg, 'prevu': p.prevu, 'livre': p.livre, 'km': p.km, 'route': p.route}
                       for p in sorted(ps, key=lambda p: p.position)],
        })
    return resultat


def periode_historique():
    au = lire_date(request.args.get('au'))
    du = lire_date(request.args.get('du') or (date.fromisoformat(au) - timedelta(days=30)).isoformat())
    if du > au:
        abort(400, 'La date de début est après la date de fin.')
    return du, au


@app.get('/api/tournees/historique')
def lire_historique_tournees():
    du, au = periode_historique()
    return jsonify(du=du, au=au, tournees=historique_tournees(du, au))


# ----------------------
# EXPORT EXCEL
# ----------------------

JOURS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche']


def lignes_export():
    """Toutes les lignes de commandes, de la plus ancienne à la plus récente."""
    return [(o, l) for o in Commande.query.order_by(Commande.jour, Commande.magasin, Commande.id) for l in o.lignes]


def extras_export():
    return db.session.execute(db.select(Extra, Camion.date).join(Camion).order_by(Camion.date, Extra.id)).all()


def categorie(produit):
    return next((c for c, (_, noms) in VARIETES.items() if produit.casefold() in (n.casefold() for n in noms)), 'Hors liste')


@app.get('/api/export/choix')
def choix_export():
    lignes = lignes_export()
    tri = lambda noms: sorted(noms, key=str.casefold)
    return jsonify(magasins=tri({o.magasin for o, _ in lignes} | {m.nom for m in Magasin.query}),
                   varietes=tri({l.produit for _, l in lignes} | {e.produit for e, _ in extras_export()}))


@app.post('/api/export')
def exporter():
    """Fichier Excel des données choisies ; avec apercu=true, seulement ce qu'il contiendrait."""
    data = corps()
    du, au = (lire_date(data[k]) if data.get(k) else None for k in ('du', 'au'))
    if du and au and du > au:
        abort(400, 'La date de début est après la date de fin.')
    selon_livraison = data.get('date') == 'livraison'
    listes = {}
    for k in ('magasins', 'varietes', 'feuilles'):
        listes[k] = data.get(k) or []
        if not isinstance(listes[k], list) or not all(isinstance(x, str) for x in listes[k]):
            abort(400, 'Filtre invalide.')

    def garde(liste, valeur):
        choisis = {x.casefold() for x in listes[liste]}
        return not choisis or valeur.casefold() in choisis

    def periode(jour):
        return not (du or au) or bool(jour) and (not du or jour >= du) and (not au or jour <= au)

    lignes = [(o, l) for o, l in lignes_export()
              if periode(o.camion.date if selon_livraison else o.jour)
              and garde('magasins', o.magasin) and garde('varietes', l.produit)]
    # Les « + » et les retours n'ont pas de date de commande : c'est toujours celle de la livraison.
    extras = [(e, livraison) for e, livraison in extras_export() if periode(livraison) and garde('varietes', e.produit)]
    kg = round(sum(l.quantite for _, l in lignes if l.unite == 'kg'), 2)
    if data.get('apercu') is True:
        return jsonify(commandes=len({o.id for o, _ in lignes}), lignes=len(lignes), kg=kg, extras=len(extras))

    from export_excel import classeur  # chargé seulement ici : il est lent à démarrer
    jour = lambda texte: date.fromisoformat(texte) if texte else None
    nom_jour = lambda texte: JOURS[date.fromisoformat(texte).weekday()] if texte else ''
    etat = lambda o: 'Terminée' if o.termine else 'À livrer' if o.camion.date else 'À répartir'

    def mesures(groupe):
        """Caisses, kilos et pièces d'un groupe de lignes."""
        return [round(sum(l.quantite / l.kg_caisse for l in groupe if l.kg_caisse), 2),
                round(sum(l.quantite for l in groupe if l.unite == 'kg'), 2),
                round(sum(l.quantite for l in groupe if l.unite != 'kg'), 2)]

    def grouper(cle):
        groupes = {}
        for o, l in lignes:
            groupes.setdefault(cle(o, l), []).append((o, l))
        return groupes.items()

    ls = lambda g: [l for _, l in g]
    nb = lambda g: len({o.id for o, _ in g})
    total = mesures(ls(lignes))
    variete = {}  # « gala » et « Gala » comptent ensemble
    for produit in [l.produit for _, l in lignes] + [e.produit for e, _ in extras]:
        variete.setdefault(produit.casefold(), produit)

    def extras_par_jour():
        groupes = {}
        for e, livraison in extras:
            groupes.setdefault((livraison, e.sorte, e.produit.casefold()), []).append(e.caisses)
        return [[jour(j), nom_jour(j), 'Les +' if sorte == 'plus' else 'Retour', variete[p],
                 sum(c or 0 for c in caisses) or None] for (j, sorte, p), caisses in groupes.items()]

    toutes = {
        'varietes': lambda: (
            'Total par variété', ['Variété', 'Catégorie', 'Commandes', 'Caisses', 'Kg', 'Pièces'],
            sorted(([variete[k] + (f' (caisses de {GRANDE_CAISSE} kg)' if grande else ''), categorie(variete[k]), nb(g), *mesures(ls(g))]
                    for (k, grande), g in grouper(lambda o, l: (l.produit.casefold(), l.kg_caisse == GRANDE_CAISSE))), key=lambda x: (-x[4], x[0])),
            ['Total', '', nb(lignes), *total]),
        'magasins': lambda: (
            'Total par magasin', ['Magasin', 'Commandes', 'Caisses', 'Kg', 'Pièces', 'Dernière commande'],
            sorted(([g[0][0].magasin, nb(g), *mesures(ls(g)), jour(max(o.jour for o, _ in g))]
                    for _, g in grouper(lambda o, l: o.magasin.casefold())), key=lambda x: x[0].casefold()),
            ['Total', nb(lignes), *total, None]),
        'commandes': lambda: (
            'Commandes',
            ['Date commande', 'Magasin', 'Caisses', 'Kg', 'Pièces', 'Date livraison', 'Jour livraison', 'État', 'Note'],
            [[jour(o.jour), o.magasin, *mesures(ls(g)), jour(o.camion.date), nom_jour(o.camion.date), etat(o), o.note]
             for g in (g for _, g in grouper(lambda o, l: o.id)) for o in [g[0][0]]], None),
        'detail': lambda: (
            'Détail',
            ['Date commande', 'Magasin', 'Variété', 'Catégorie', 'Caisses', 'Kg', 'Pièces', 'Kg par caisse',
             'Date livraison', 'Jour livraison', 'État', 'Note'],
            [[jour(o.jour), o.magasin, l.produit, categorie(l.produit), *(x or None for x in mesures([l])), l.kg_caisse,
              jour(o.camion.date), nom_jour(o.camion.date), etat(o), o.note] for o, l in lignes], None),
        'extras': lambda: (
            'Les + et retours', ['Date livraison', 'Jour livraison', 'Type', 'Variété', 'Caisses'], extras_par_jour(), None),
        'carnet': lambda: (
            'Liste des magasins', ['Magasin', "Jours d'appel", 'Interlocuteur', 'Téléphone', 'Dernier appel', 'Note'],
            [[m.nom, ', '.join(JOURS[int(j) - 1] for j in m.jours_appel), m.interlocuteur, m.telephone,
              jour((m.dernier_appel or '')[:10]), m.note]
             for m in sorted(Magasin.query, key=lambda m: m.nom.casefold()) if garde('magasins', m.nom)], None),
    }
    def sans_pieces(titre, colonnes, rangs, bas):
        """La colonne « Pièces » n'apparaît que si un produit est vendu à la pièce."""
        if total[2] or 'Pièces' not in colonnes:
            return titre, colonnes, rangs, bas
        i = colonnes.index('Pièces')
        coupe = lambda rang: rang and rang[:i] + rang[i + 1:]
        return titre, coupe(colonnes), [coupe(x) for x in rangs], coupe(bas)

    choisies = [sans_pieces(*f()) for cle, f in toutes.items() if cle in listes['feuilles']]
    if not choisies:
        abort(400, 'Choisissez au moins un tableau à mettre dans le fichier.')
    return send_file(classeur(choisies), as_attachment=True, download_name=f'livraisons-{date.today().isoformat()}.xlsx',
                     mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')


# ----------------------
# MAGASIN : INVENTAIRE
# ----------------------

@app.get('/categories/items/inventory/list')
def list_inventory():
    return jsonify([{
        'Category': i.Category, 'Category_Id': i.Category_Id, 'Item_name': i.Item_name,
        'Item_Id': i.Item_Id, 'Quantity_Available': i.Quantity_Available, 'unit_price': i.unit_price,
    } for i in Item.query.all()])


CATEGORIES = {'Pommes': 1, 'Poires': 2, 'Jus': 3, 'Autres produits': 4}


@app.post('/categories/items/create')
def create_item():
    data = corps()
    categorie = data.get('Category')
    if categorie not in CATEGORIES:
        abort(400, 'Catégorie invalide.')
    nom = lire_texte(data.get('Item_name'), "Nom de l'article")
    if any(i.Item_name.casefold() == nom.casefold() for i in Item.query):
        abort(409, 'Cet article existe déjà.')
    prix = lire_nombre(data.get('unit_price'), 'Prix')
    base = CATEGORIES[categorie] * 100
    # 101-199 pour les pommes, 201-299 pour les poires, etc.
    pris = {i.Item_Id for i in Item.query}
    item_id = next((n for n in range(base + 1, base + 100) if n not in pris), max(pris | {999}) + 1)
    db.session.add(Item(Item_Id=item_id, Category=categorie, Category_Id=CATEGORIES[categorie],
                        Item_name=nom, Quantity_Available=0, unit_price=prix))
    db.session.commit()
    return jsonify(message='Article créé', Item_Id=item_id)


@app.put('/categories/items/inventory/append_object')
def append_inventory():
    return changer_stock(1)


@app.put('/categories/items/inventory/remove_object')
def remove_inventory():
    return changer_stock(-1)


def changer_stock(signe):
    data = corps()
    item = db.session.get(Item, data.get('Item_Id') or 0)
    if not item:
        abort(404, 'Article introuvable.')
    item.Quantity_Available = max(0, item.Quantity_Available + signe * int(lire_nombre(data.get('Quantity'), 'Quantité')))
    db.session.commit()
    return jsonify(message='Stock mis à jour')


# ----------------------
# MAGASIN : HISTORIQUE DES VENTES
# ----------------------

@app.post('/history')
def add_sales():
    ventes = request.get_json()
    if not isinstance(ventes, list) or not ventes:
        abort(400, 'Panier vide.')
    order_id = str(uuid.uuid4())[:8]
    aujourdhui = datetime.now().strftime('%Y-%m-%d')
    try:
        for s in ventes:
            db.session.add(Sale(
                Order_Id=order_id, Item_Id=int(s['Item_Id']), Item_name=str(s['Item_name']),
                Quantity_Sold=int(s['Quantity_Sold']), Sale_Amount=float(s['Sale_Amount']),
                Date=lire_date(s.get('Date', aujourdhui))))
    except (KeyError, TypeError, ValueError):
        abort(400, 'Panier invalide.')
    db.session.commit()
    return jsonify(message='Vente enregistrée', Order_Id=order_id)


@app.get('/history')
def get_sales():
    ventes = Sale.query
    if request.args.get('date'):
        ventes = ventes.filter_by(Date=request.args['date'])
    return jsonify([{
        'Order_Id': s.Order_Id, 'Item_Id': s.Item_Id, 'Item_name': s.Item_name,
        'Quantity_Sold': s.Quantity_Sold, 'Sale_Amount': s.Sale_Amount, 'Date': s.Date,
    } for s in ventes])


@app.delete('/history/<order_id>')
def delete_order(order_id):
    if not Sale.query.filter_by(Order_Id=order_id).delete():
        abort(404, 'Commande introuvable.')
    db.session.commit()
    return jsonify(message='Commande supprimée')


if __name__ == '__main__':
    # 0.0.0.0 : accessible depuis une tablette sur le même Wi-Fi. Jamais de mode debug ici.
    app.run(host='0.0.0.0', port=int(os.environ.get('PORT', 5003)), threaded=True)
