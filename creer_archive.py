"""Crée site-livraison.zip, l'archive à envoyer sur l'hébergeur (sans la base de données)."""
import os
import zipfile

os.chdir(os.path.dirname(os.path.abspath(__file__)))
fichiers = ['app.py', 'flask_app.py', 'produits.py', 'export_excel.py', 'requirements.txt']
for dossier in ('templates', 'static'):
    for racine, _, noms in os.walk(dossier):
        fichiers += [os.path.join(racine, nom).replace('\\', '/') for nom in noms]

with zipfile.ZipFile('site-livraison.zip', 'w', zipfile.ZIP_DEFLATED) as archive:
    for fichier in fichiers:
        archive.write(fichier, fichier)
print(f'site-livraison.zip créé ({len(fichiers)} fichiers).')
