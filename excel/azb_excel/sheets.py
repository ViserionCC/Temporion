"""Hilfen für Vorlagenblätter: Blattverweise umschreiben, Bilder/Diagramme/Tabellen kopieren, Tabellenende finden."""
from __future__ import annotations

import io
import re
from copy import copy, deepcopy
from typing import Any, Callable

from openpyxl.cell.cell import MergedCell
from openpyxl.formula import Tokenizer
from openpyxl.formula.translate import Translator
from openpyxl.utils import column_index_from_string, range_boundaries
from openpyxl.worksheet.formula import ArrayFormula
from openpyxl.worksheet.worksheet import Worksheet

Rewrite = Callable[[str], str]


def _quoted(title: str) -> str:
    return "'" + title.replace("'", "''") + "'"


def sheet_ref_rewriter(old: str, new: str, tables: dict[str, str] | None = None) -> Rewrite:
    """Ersetzt in einem Bezug den Blattnamen `old` durch `new` (und ggf. Tabellennamen)."""
    sheet = re.compile(rf"(?:{re.escape(_quoted(old))}|(?<![\w.'\]]){re.escape(old)})!", re.I)
    names = {k.lower(): v for k, v in (tables or {}).items()}
    table = re.compile(rf"(?<![\w.])({'|'.join(map(re.escape, names))})(?=\[)", re.I) if names else None

    def rewrite(ref: str) -> str:
        ref = sheet.sub(lambda _m: _quoted(new) + "!", ref)
        return table.sub(lambda m: names[m.group(1).lower()], ref) if table else ref

    return rewrite


def rewrite_formula(formula: str, rewrite: Rewrite) -> str:
    """Wendet `rewrite` nur auf Bezüge an, nie auf Texte innerhalb der Formel."""
    tok = Tokenizer(formula)
    for t in tok.items:
        if t.type == "OPERAND" and t.subtype == "RANGE":
            t.value = rewrite(t.value)
    return tok.render()


def _rewrite_chart(node: Any, rewrite: Rewrite) -> None:
    """Datenbezüge eines Diagramms (numRef/strRef … .f) anpassen."""
    seen: set[int] = set()
    stack = [node]
    while stack:
        n = stack.pop()
        if n is None or isinstance(n, (str, int, float, bool)) or id(n) in seen:
            continue
        seen.add(id(n))
        if isinstance(n, (list, tuple)):
            stack.extend(n)
            continue
        if type(n).__name__ in ("NumRef", "StrRef", "MultiLevelStrRef") and isinstance(n.f, str):
            n.f = rewrite(n.f)
        stack.extend(getattr(n, "__dict__", {}).values())


def rewrite_sheet(ws: Worksheet, rewrite: Rewrite) -> None:
    for row in ws.iter_rows():
        for cell in row:
            v = cell.value
            if cell.data_type != "f":
                continue
            if isinstance(v, str):
                cell.value = rewrite_formula(v, rewrite)
            elif isinstance(v, ArrayFormula) and isinstance(v.text, str):
                v.text = rewrite_formula(v.text, rewrite)
    for rng in ws.conditional_formatting:
        for rule in rng.rules:
            rule.formula = [rewrite(f) for f in rule.formula]
    for dv in ws.data_validations.dataValidation:
        dv.formula1 = rewrite(dv.formula1) if dv.formula1 else dv.formula1
        dv.formula2 = rewrite(dv.formula2) if dv.formula2 else dv.formula2
    for chart in ws._charts:
        _rewrite_chart(chart, rewrite)
    for name in ws.defined_names.values():
        name.attr_text = rewrite(name.attr_text)


def copy_drawings(src: Worksheet, dst: Worksheet) -> None:
    """Bilder und Diagramme mitkopieren (copy_worksheet lässt beide weg)."""
    from openpyxl.drawing.image import Image  # benötigt Pillow

    for img in src._images:
        data = img._data()  # schließt die Quelle, daher danach neu setzen
        new = Image(io.BytesIO(data))
        img.ref, img.format = io.BytesIO(data), new.format
        new.width, new.height, new.anchor = img.width, img.height, deepcopy(img.anchor)
        dst.add_image(new)
    for chart in src._charts:
        dst.add_chart(deepcopy(chart))


def copy_tables(src: Worksheet, dst: Worksheet, suffix: str) -> dict[str, str]:
    """Excel-Tabellen kopieren. Tabellennamen müssen in der Mappe eindeutig sein; liefert alt -> neu."""
    renamed: dict[str, str] = {}
    for t in src.tables.values():
        new = deepcopy(t)
        new.name = new.displayName = f"{t.displayName}_{suffix}"
        renamed[t.displayName] = new.displayName
        dst.add_table(new)
    return renamed


_ROWS_RE = re.compile(r"\$?[A-Z]{1,3}\$?(\d+):\$?[A-Z]{1,3}\$?(\d+)", re.I)


def find_footer(ws: Worksheet, first: int, columns: dict[str, str], value_fields: tuple[str, ...]) -> int | None:
    """
    Erste Zeile unter der Tabelle, die nicht überschrieben werden darf: eine Summe über darüberliegende
    Zeilen in einer zugeordneten Spalte oder eine Beschriftung (Text ohne Ziffern) in einer Datums-/Stundenspalte.
    """
    cols = [(f, column_index_from_string(c)) for f, c in columns.items()]
    for r in range(first, (ws.max_row or 0) + 1):
        for field, c in cols:
            cell = ws._cells.get((r, c))
            v = cell.value if cell is not None else None
            if not isinstance(v, str) or not v.strip():
                continue
            if cell.data_type == "f":
                if any(int(a) < int(b) and first <= int(b) < r for a, b in _ROWS_RE.findall(v)):
                    return r
            elif r > first and field in value_fields and not any(ch.isdigit() for ch in v):
                return r
    return None


def clear_values(ws: Worksheet, first: int, last: int, columns: dict[str, str]) -> None:
    """Entfernt Beispielwerte aus den zugeordneten Spalten. Formate und Formeln der Vorlage bleiben."""
    for r in range(first, last + 1):
        for col in columns.values():
            cell = ws._cells.get((r, column_index_from_string(col)))
            if cell is not None and not isinstance(cell, MergedCell) and cell.data_type != "f":
                cell.value = None


def extend_rows(ws: Worksheet, first: int, old_last: int, new_last: int, columns: dict[str, str]) -> None:
    """Zeilen hinter der vorbereiteten Tabelle wie die erste Datenzeile formatieren; Zeilenformeln fortführen."""
    mapped = {column_index_from_string(c) for c in columns.values()}
    source = [ws.cell(row=first, column=c) for c in range(1, (ws.max_column or 1) + 1)]
    height = ws.row_dimensions[first].height
    for r in range(old_last + 1, new_last + 1):
        if height is not None:
            ws.row_dimensions[r].height = height
        for s in source:
            if isinstance(s, MergedCell):
                continue
            cell = ws.cell(row=r, column=s.column)
            if s.has_style:
                cell._style = copy(s._style)
            if s.data_type == "f" and isinstance(s.value, str) and s.column not in mapped:
                cell.value = Translator(s.value, origin=s.coordinate).translate_formula(cell.coordinate)
    for t in ws.tables.values():
        c1, r1, c2, r2 = range_boundaries(t.ref)
        if r1 <= first <= r2 < new_last and r2 >= old_last:
            t.ref = re.sub(r"\d+$", str(new_last), t.ref)
            if t.autoFilter is not None:
                t.autoFilter.ref = t.ref
