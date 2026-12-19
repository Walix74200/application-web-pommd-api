# Variétés proposées dans les commandes à livrer, avec le poids d'une caisse en kg.
VARIETES = {
    'Pommes': (5, ['Belchard', 'Elstar', 'Granny', 'Canada', 'Boskoop', 'Gala', 'Golden', 'Goldrush', 'Idared', 'Pinova',
                   'Braeburn', 'Jonagold', 'Daliclass', 'Tonik', 'Reinette', 'Mélanges', 'Pommes retours']),
    'Poires': (3, ['Comice', 'Conférence', 'Crassane', 'Abathe', 'Poires retours']),
}
GRANDE_CAISSE = 14  # kg ; de temps en temps, des pommes partent en grandes caisses

# Articles de la vente en magasin, insérés uniquement si la base est vide.
PRODUITS = [
    {'Item_Id': 101, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Belchard Chantecler', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 102, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Belle de Boskoop', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 103, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Braeburn', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 104, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Elstar', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 105, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Gala', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 106, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Gala BIO', 'Quantity_Available': 50, 'unit_price': 1.4},
    {'Item_Id': 107, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Golden', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 108, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Goldrush Delisdor', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 109, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Goldrush Delisdor BIO', 'Quantity_Available': 50, 'unit_price': 1.4},
    {'Item_Id': 110, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Granny Smith', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 111, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Idared', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 112, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Jonagold', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 113, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Melrose', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 114, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Pinova', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 115, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Reinette', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 116, 'Category': 'Pommes', 'Category_Id': 1, 'Item_name': 'Pomme Reinette grise du Canada', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 201, 'Category': 'Poires', 'Category_Id': 2, 'Item_name': 'Poire Comice', 'Quantity_Available': 50, 'unit_price': 1.2},
    {'Item_Id': 202, 'Category': 'Poires', 'Category_Id': 2, 'Item_name': 'Poire Conférence', 'Quantity_Available': 50, 'unit_price': 1.2},
    {'Item_Id': 203, 'Category': 'Poires', 'Category_Id': 2, 'Item_name': 'Poire Crassane', 'Quantity_Available': 50, 'unit_price': 1.2},
    {'Item_Id': 301, 'Category': 'Jus', 'Category_Id': 3, 'Item_name': 'Jus de pomme', 'Quantity_Available': 50, 'unit_price': 2.5},
    {'Item_Id': 302, 'Category': 'Jus', 'Category_Id': 3, 'Item_name': 'Jus de pomme BIB', 'Quantity_Available': 50, 'unit_price': 6.5},
    {'Item_Id': 303, 'Category': 'Jus', 'Category_Id': 3, 'Item_name': 'Jus de pomme pétillant', 'Quantity_Available': 50, 'unit_price': 3.25},
    {'Item_Id': 401, 'Category': 'Légumes', 'Category_Id': 4, 'Item_name': 'Carottes des sables', 'Quantity_Available': 50, 'unit_price': 1.1},
    {'Item_Id': 402, 'Category': 'Autres produits', 'Category_Id': 4, 'Item_name': 'Clémentines BIO', 'Quantity_Available': 50, 'unit_price': 2.5},
    {'Item_Id': 403, 'Category': 'Autres produits', 'Category_Id': 4, 'Item_name': 'Oranges BIO', 'Quantity_Available': 50, 'unit_price': 2.5},
    {'Item_Id': 404, 'Category': 'Légumes', 'Category_Id': 4, 'Item_name': 'Pommes de terre', 'Quantity_Available': 50, 'unit_price': 11.0},
]

# Les anciennes commandes utilisaient les noms ci-dessus : « Pomme Gala » devient « Gala ».
ANCIENS_NOMS = {p['Item_name'].casefold(): p['Item_name'].split(' ', 1)[1]
                for p in PRODUITS if p['Category'] in VARIETES}
ANCIENS_NOMS.update({
    'pomme belchard chantecler': 'Belchard',
    'pomme belle de boskoop': 'Boskoop',
    'pomme goldrush delisdor': 'Goldrush',
    'pomme goldrush delisdor bio': 'Goldrush BIO',
    'pomme granny smith': 'Granny',
    'pomme reinette grise du canada': 'Canada',
})
