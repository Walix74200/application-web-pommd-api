"""Écrit un fichier Excel à partir de simples listes."""
from datetime import date
from io import BytesIO

from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

VERT = PatternFill('solid', fgColor='1C6B3A')
GRIS = PatternFill('solid', fgColor='E2E7E1')
TRAIT = Border(bottom=Side(style='thin', color='CFD7CF'))


def ecrire(cellule, valeur):
    if isinstance(valeur, str):
        cellule.value = ILLEGAL_CHARACTERS_RE.sub('', valeur)
        cellule.data_type = 's'  # un nom qui commence par « = » ne doit pas devenir une formule
    else:
        cellule.value = valeur
        if isinstance(valeur, date):
            cellule.number_format = 'DD/MM/YYYY'
            cellule.alignment = Alignment(horizontal='center')
        elif isinstance(valeur, (int, float)):
            cellule.number_format = '#,##0.##' if valeur % 1 else '#,##0'


def classeur(feuilles):
    """feuilles : liste de (titre, colonnes, lignes, total ou None)."""
    livre = Workbook()
    livre.remove(livre.active)
    for titre, colonnes, lignes, total in feuilles:
        f = livre.create_sheet(titre)
        for x, nom in enumerate(colonnes, 1):
            c = f.cell(1, x, nom)
            c.font, c.fill = Font(bold=True, color='FFFFFF'), VERT
            premiere = next((l[x - 1] for l in lignes if l[x - 1] is not None), '')
            cote = 'center' if isinstance(premiere, date) else 'right' if isinstance(premiere, (int, float)) else 'left'
            c.alignment = Alignment(horizontal=cote, vertical='center')
        f.row_dimensions[1].height = 22
        for y, ligne in enumerate(lignes, 2):
            for x, valeur in enumerate(ligne, 1):
                c = f.cell(y, x)
                ecrire(c, valeur)
                c.border = TRAIT
        if total and lignes:
            for x, valeur in enumerate(total, 1):
                c = f.cell(len(lignes) + 2, x)
                ecrire(c, valeur)
                c.font, c.fill = Font(bold=True), GRIS
        if lignes and not total:  # avec une ligne de total, trier mélangerait tout
            f.auto_filter.ref = f.dimensions
        f.freeze_panes = 'A2'
        for x, nom in enumerate(colonnes, 1):
            textes = [10 if isinstance(l[x - 1], date) else len(str(l[x - 1] if l[x - 1] is not None else ''))
                      for l in lignes]
            f.column_dimensions[get_column_letter(x)].width = min(50, max([len(nom) + 4, *(t + 3 for t in textes)]))
        f.page_setup.orientation = 'landscape'
        f.page_setup.fitToWidth, f.page_setup.fitToHeight = 1, 0
        f.sheet_properties.pageSetUpPr.fitToPage = True
        f.print_title_rows = '1:1'
    sortie = BytesIO()
    livre.save(sortie)
    sortie.seek(0)
    return sortie
