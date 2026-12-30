"""
Export: befüllt die Originalvorlage (Arbeitszeitaufzeichnung_Vorlage.xlsx) – ein Blatt pro Monat.

Aufruf:  python3 -m azb_excel.export        (aus dem Verzeichnis excel/, JSON auf stdin)
         python excel/azb_excel/cli.py export

Eingabe-JSON (siehe docs/EXCEL.md, Abschnitt "Export-Eingabe"):
{
  "templatePath": "…/Arbeitszeitaufzeichnung_Vorlage.xlsx",
  "outputPath":   "…/export.xlsx",
  "employeeName": "Max Muster",
  "months": [
    { "year": 2026, "month": 3,
      "days": [
        { "date": "2026-03-18", "hasRecord": true,
          "intervals": [{"start": "08:00", "end": "12:00"}, {"start": "12:30", "end": "16:30"}],
          "breakMode": "none", "breaks": [], "breakMinutes": 0,
          "netMinutes": 480, "actualMinutes": 480,
          "absence": null, "note": "", "holidayName": null }
      ] }
  ]
}

Die Vorlage wird nur gelesen. Berechnungen (netMinutes, actualMinutes, Gutschriften) liefert das
Backend (@azb/shared); Python erzeugt lediglich die Excel-Formeln und prüft, dass sie dasselbe
Ergebnis liefern – sonst wird der Wert geschrieben.
"""
from __future__ import annotations

import calendar
import json
import os
import re
import sys
import zipfile
from copy import copy
from typing import Any

from openpyxl import load_workbook
from openpyxl.styles import Alignment
from openpyxl.worksheet.worksheet import Worksheet

from .sheets import copy_drawings, copy_tables, rewrite_sheet, sheet_ref_rewriter
from .common import (
    DAY_MINUTES, MONTH_NAMES_DE, WEEKDAY_SHORT_DE, ExcelError, format_duration, minutes_to_hhmm,
    minutes_to_time, parse_hhmm, parse_iso_date, write_stream,
)

# ---------------------------------------------------------------------------------------------
# Zellzuordnung der Vorlage (Blatt "Tabelle1")
# ---------------------------------------------------------------------------------------------
TEMPLATE_SHEET = "Tabelle1"
CELL_EMPLOYEE = "G1"      # rechts neben "DN:" (F1)
CELL_MONTH = "I1"         # enthält die Beschriftung "Monat:" -> wird zu "Monat: Jänner 2026"
MONTH_LABEL = "Monat:"
# Druckbild wie die alte Aufzeichnung: Tageszeilen so hoch, dass die Tabelle die A4-Seite in der Höhe füllt
# (Vorlage: 17 pt -> 18,4 pt; Gesamthöhe bleibt innerhalb des Druckbereichs einer Seite).
DAY_ROW_HEIGHT = 18.4
FIRST_DAY_ROW = 3         # Zeile 3 = Tag 1 … Zeile 33 = Tag 31
COL_WEEKDAY = "B"
COL_START1, COL_END1 = "C", "D"
COL_BREAK = "E"
COL_START2, COL_END2 = "F", "G"
COL_TOTAL = "H"
COL_NOTE = "I"

FMT_TIME = "hh:mm"
FMT_DURATION = "General"  # Dezimalstunden: 8 / 5,5 / 8,75
FMT_MINUTES = "0"

ABSENCE_TEXT = {
    "vacation": "URLAUB",
    "sick": "KRANK",
    "doctor": "ARZT",
    "holiday": "FEIERTAG",
    "comp_time": "ZA",
    "other": "ABWESEND",
}
DASH = "–"  # Halbgeviertstrich wie in der Kopfzeile "Pause von – bis"

MAX_MONTHS = 240


def day_row(day: int) -> int:
    return FIRST_DAY_ROW + day - 1


def sheet_title(year: int, month: int) -> str:
    return f"{MONTH_NAMES_DE[month - 1]} {year}"


# ---------------------------------------------------------------------------------------------
# Blatt kopieren (openpyxl.copy_worksheet überträgt nicht alles)
# ---------------------------------------------------------------------------------------------
def copy_template_sheet(wb, src: Worksheet, title: str) -> Worksheet:
    """Kopiert das Vorlagenblatt inkl. aller Druck-/Layout-Eigenschaften."""
    ws = wb.copy_worksheet(src)
    ws.title = title
    # copy_worksheet kopiert: Zellen+Stile, Zeilen/Spalten-Dimensionen, sheet_format,
    # sheet_properties, verbundene Zellen, Seitenränder, page_setup, print_options.
    # Explizit nachziehen:
    ws.HeaderFooter = copy(src.HeaderFooter)                      # Kopf-/Fußzeilen
    ws.sheet_properties.pageSetUpPr = copy(src.sheet_properties.pageSetUpPr)
    ws.sheet_properties.outlinePr = copy(src.sheet_properties.outlinePr)
    ws.page_setup = copy(src.page_setup)
    ws.print_options = copy(src.print_options)
    ws.page_margins = copy(src.page_margins)
    if src.print_title_rows:
        ws.print_title_rows = src.print_title_rows
    if src.print_title_cols:
        ws.print_title_cols = src.print_title_cols
    if src.print_area:
        # print_area liefert "'Blatt'!$A$1:$I$39" – nur den Bereich übernehmen
        areas = [a.split("!")[-1] for a in str(src.print_area).split(",")]
        ws.print_area = ",".join(areas)
    ws.sheet_format = copy(src.sheet_format)
    ws.views = copy(src.views)
    ws.views.sheetView = [copy(v) for v in src.views.sheetView]
    for v in ws.views.sheetView:
        v.tabSelected = False
    ws.protection = copy(src.protection)
    for rng in src.conditional_formatting:
        for rule in rng.rules:
            ws.conditional_formatting.add(str(rng.sqref), copy(rule))
    for dv in src.data_validations.dataValidation:
        ws.add_data_validation(copy(dv))
    ws.row_breaks = copy(src.row_breaks)
    ws.col_breaks = copy(src.col_breaks)
    if src._images or src._charts:
        copy_drawings(src, ws)
    tables = copy_tables(src, ws, str(len(wb.worksheets))) if src.tables else {}
    # Bezüge auf das eigene Blatt sollen auf die Kopie zeigen, nicht auf die Vorlage
    rewrite_sheet(ws, sheet_ref_rewriter(src.title, ws.title, tables))
    return ws


def rename_sheet(wb, ws: Worksheet, title: str) -> None:
    """Benennt ein Blatt um und zieht alle Bezüge der Mappe nach (Formeln, Namen, Diagramme)."""
    old = ws.title
    ws.title = title
    rewrite = sheet_ref_rewriter(old, ws.title)
    for sheet in wb.worksheets:
        rewrite_sheet(sheet, rewrite)
    for name in wb.defined_names.values():
        name.attr_text = rewrite(name.attr_text)


def reset_view(ws: Worksheet, selected: bool) -> None:
    """Ansicht auf A1 setzen (die Vorlage ist auf Zeile 16 gescrollt); Layout bleibt unverändert."""
    for v in ws.views.sheetView:
        v.topLeftCell = "A1"
        v.tabSelected = selected
        for sel in v.selection:
            sel.activeCell = "A1"
            sel.sqref = "A1"


# ---------------------------------------------------------------------------------------------
# Tage befüllen
# ---------------------------------------------------------------------------------------------
def _set(ws: Worksheet, ref: str, value: Any, number_format: str | None = None) -> None:
    """Setzt nur Wert (und ggf. Zahlenformat). Schrift, Rahmen, Füllung, Ausrichtung bleiben."""
    cell = ws[ref]
    cell.value = value
    if number_format is not None:
        cell.number_format = number_format


def _shrink_to_fit(cell, horizontal: str | None = None) -> None:
    """Ergänzt nur "An Zellgröße anpassen" (alle übrigen Ausrichtungsangaben der Vorlage bleiben).
    Verhindert, dass lange Inhalte über den Tabellenrand ragen und eine leere 2. Druckseite erzeugen."""
    al = copy(cell.alignment)
    cell.alignment = Alignment(
        horizontal=horizontal or al.horizontal, vertical=al.vertical, wrap_text=False, shrink_to_fit=True,
        indent=al.indent, text_rotation=al.text_rotation,
    )


def _mod_minutes(start: int, end: int) -> int:
    """Entspricht MOD(Ende-Beginn;1) in Minuten (über Mitternacht korrekt)."""
    return (end - start) % DAY_MINUTES


def _time_fn_minutes(minutes: int) -> int:
    """Excel TIME(0;x;0) liefert nur den Bruchteil eines Tages."""
    return minutes % DAY_MINUTES


def _int(v: Any, default: int = 0) -> int:
    if v is None:
        return default
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise ExcelError("Ungültiger Zahlenwert im Export-Datensatz.")
    return int(round(v))


def fill_day(ws: Worksheet, day: dict[str, Any], year: int, month: int,
             cached: dict[str, float] | None = None) -> None:
    date = parse_iso_date(day.get("date"))
    if date.year != year or date.month != month:
        raise ExcelError("Tag liegt nicht im angegebenen Monat.")
    r = day_row(date.day)
    _set(ws, f"{COL_WEEKDAY}{r}", WEEKDAY_SHORT_DE[date.weekday()])

    note_parts: list[str] = []
    has_record = bool(day.get("hasRecord"))
    holiday_name = day.get("holidayName")

    if not has_record:
        if holiday_name:
            # gesetzlicher Feiertag ohne Eintrag: wie in den Alt-Dateien "FEIERTAG" in C, Name in I
            _set(ws, f"{COL_START1}{r}", ABSENCE_TEXT["holiday"])
            _set(ws, f"{COL_NOTE}{r}", str(holiday_name))
            _shrink_to_fit(ws[f"{COL_NOTE}{r}"])
        return

    intervals = day.get("intervals") or []
    placed = [(parse_hhmm(iv["start"]), parse_hhmm(iv["end"])) for iv in intervals]
    absence = day.get("absence")
    credited = 0
    if absence:
        a_type = absence.get("type")
        if a_type not in ABSENCE_TEXT:
            raise ExcelError("Ungültiger Abwesenheitstyp im Export-Datensatz.")
        credited = _int(absence.get("creditedMinutes"))
    net = _int(day.get("netMinutes"))
    actual = _int(day.get("actualMinutes"), net + credited)

    # --- Pausentext (Spalte E: "Pause von – bis") ---
    break_pieces: list[str] = []
    if len(placed) >= 2 and placed[0][1] % DAY_MINUTES != placed[1][0] % DAY_MINUTES:
        break_pieces.append(f"{minutes_to_hhmm(placed[0][1])}{DASH}{minutes_to_hhmm(placed[1][0])}")
    break_mode = day.get("breakMode") or "none"
    if break_mode == "intervals":
        for br in day.get("breaks") or []:
            break_pieces.append(f"{minutes_to_hhmm(parse_hhmm(br['start']))}{DASH}{minutes_to_hhmm(parse_hhmm(br['end']))}")
    elif break_mode == "duration" and _int(day.get("breakMinutes")) > 0:
        break_pieces.append(format_duration(_int(day.get("breakMinutes"))))

    if placed:
        (s1, e1) = placed[0]
        _set(ws, f"{COL_START1}{r}", minutes_to_time(s1), FMT_TIME)
        _set(ws, f"{COL_END1}{r}", minutes_to_time(e1), FMT_TIME)
        gross = _mod_minutes(s1, e1)
        if len(placed) >= 2:
            (s2, e2) = placed[1]
            _set(ws, f"{COL_START2}{r}", minutes_to_time(s2), FMT_TIME)
            _set(ws, f"{COL_END2}{r}", minutes_to_time(e2), FMT_TIME)
            gross += _mod_minutes(s2, e2)
        if len(placed) > 2:
            extra = ", ".join(f"{minutes_to_hhmm(s)}{DASH}{minutes_to_hhmm(e)}" for s, e in placed[2:])
            note_parts.append(f"weitere Arbeitszeit: {extra}")

        if absence:
            note_parts.append(f"{ABSENCE_TEXT[absence['type']]} {format_duration(credited)}")

        # --- Tagesarbeitszeit H: Formel wie in den Alt-Dateien, mit MOD für Mitternacht ---
        formula = f"=MOD({COL_END2}{r}-{COL_START2}{r},1)+MOD({COL_END1}{r}-{COL_START1}{r},1)"
        formula_minutes = gross
        deduction = gross - net  # explizite/pauschale Pausen (Modus intervals/duration)
        if len(placed) <= 2 and deduction > 0:
            formula += f"-TIME(0,{deduction},0)"
            formula_minutes -= _time_fn_minutes(deduction)
        if credited > 0:
            formula += f"+TIME(0,{credited},0)"
            formula_minutes += _time_fn_minutes(credited)
        if len(placed) <= 2 and formula_minutes == actual:
            # Dezimalstunden (z. B. 8 oder 5,5), auf 2 Nachkommastellen gerundet
            _set(ws, f"{COL_TOTAL}{r}", f"=ROUND(({formula[1:]})*24,2)", FMT_DURATION)
            if cached is not None:
                cached[f"{COL_TOTAL}{r}"] = round(actual / 60, 2)
        else:
            _set(ws, f"{COL_TOTAL}{r}", round(actual / 60, 2), FMT_DURATION)
    elif absence:
        _set(ws, f"{COL_START1}{r}", ABSENCE_TEXT[absence["type"]])
        # Urlaub und Feiertag: keine Tagesarbeitszeit anzeigen (Spalte H bleibt leer)
        if absence["type"] not in ("vacation", "holiday"):
            _set(ws, f"{COL_TOTAL}{r}", round(actual / 60, 2), FMT_DURATION)

    # Spalte E: gesamte Pausenzeit in Minuten (Lücken zwischen Intervallen + explizite/pauschale Pausen)
    break_total = sum(_mod_minutes(placed[i][1], placed[i + 1][0]) for i in range(len(placed) - 1))
    if break_mode == "intervals":
        break_total += sum(_mod_minutes(parse_hhmm(b["start"]), parse_hhmm(b["end"])) for b in day.get("breaks") or [])
    elif break_mode == "duration":
        break_total += max(0, _int(day.get("breakMinutes")))
    if break_total > 0:
        cell = ws[f"{COL_BREAK}{r}"]
        cell.value = break_total
        cell.number_format = FMT_MINUTES
        if len(break_pieces) > 1:
            note_parts.append("Pausen: " + ", ".join(break_pieces))

    # Zahlen/Zeiten in C–H zentriert (nur die horizontale Ausrichtung ändert sich)
    for col in (COL_START1, COL_END1, COL_BREAK, COL_START2, COL_END2, COL_TOTAL):
        c = ws[f"{col}{r}"]
        if c.value is not None:
            al = copy(c.alignment)
            c.alignment = Alignment(horizontal="center", vertical=al.vertical, wrap_text=al.wrap_text,
                                    shrink_to_fit=al.shrink_to_fit, indent=al.indent, text_rotation=al.text_rotation)

    for text in (day.get("note"), (absence or {}).get("note")):
        text = (text or "").strip()
        if text and text not in note_parts:
            note_parts.append(text)
    if holiday_name and not note_parts:
        note_parts.append(str(holiday_name))
    if note_parts:
        _set(ws, f"{COL_NOTE}{r}", "; ".join(note_parts))
        _shrink_to_fit(ws[f"{COL_NOTE}{r}"])


def fill_header(ws: Worksheet, employee: str, year: int, month: int) -> None:
    if employee:
        _set(ws, CELL_EMPLOYEE, employee)
    label = ws[CELL_MONTH].value or MONTH_LABEL
    label = str(label).rstrip()
    _set(ws, CELL_MONTH, f"{label} {MONTH_NAMES_DE[month - 1]} {year}")
    _shrink_to_fit(ws[CELL_MONTH])


# ---------------------------------------------------------------------------------------------
# Nachbearbeitung des gespeicherten XML
# ---------------------------------------------------------------------------------------------
_HF_RE = re.compile(r"<headerFooter\b[^>]*?/>|<headerFooter\b[^>]*>.*?</headerFooter>", re.S)


def _template_header_footer(template_path: str) -> str | None:
    with zipfile.ZipFile(template_path) as z:
        names = [n for n in z.namelist() if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")]
        if not names:
            return None
        m = _HF_RE.search(z.read(sorted(names)[0]).decode("utf-8"))
        return m.group(0) if m else None


def postprocess(src: str, dst: str, template_path: str, cached_by_sheet: list[dict[str, float]]) -> None:
    """
    1. Kopf-/Fußzeile byte-genau aus der Vorlage übernehmen (openpyxl fügt nach "&12" ein
       Leerzeichen ein und würde den Fußzeilentext so verändern).
    2. Für Formelzellen in H das berechnete Ergebnis als zwischengespeicherten Wert (<v>) eintragen,
       damit auch Programme ohne Neuberechnung (Vorschau, Viewer) korrekte Werte anzeigen.
    """
    hf = _template_header_footer(template_path)
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            m = re.fullmatch(r"xl/worksheets/sheet(\d+)\.xml", item.filename)
            if m:
                xml = data.decode("utf-8")
                if hf is not None:
                    xml = _HF_RE.sub(lambda _m: hf, xml, count=1)
                idx = int(m.group(1)) - 1
                if 0 <= idx < len(cached_by_sheet):
                    for ref, val in cached_by_sheet[idx].items():
                        xml = re.sub(
                            rf'(<c r="{ref}"[^>]*>\s*<f>[^<]*</f>)\s*<v\s*/>',
                            lambda mm, v=val: f"{mm.group(1)}<v>{repr(float(v))}</v>",
                            xml, count=1,
                        )
                data = xml.encode("utf-8")
            zout.writestr(item, data)


# ---------------------------------------------------------------------------------------------
# Hauptfunktion
# ---------------------------------------------------------------------------------------------
def validate_input(data: Any) -> None:
    if not isinstance(data, dict):
        raise ExcelError("Ungültige Export-Eingabe.")
    for key in ("templatePath", "outputPath"):
        if not isinstance(data.get(key), str) or not data[key]:
            raise ExcelError(f"Export-Eingabe: '{key}' fehlt.")
    months = data.get("months")
    if not isinstance(months, list) or not months:
        raise ExcelError("Export-Eingabe: keine Monate angegeben.")
    if len(months) > MAX_MONTHS:
        raise ExcelError(f"Export-Eingabe: höchstens {MAX_MONTHS} Monate pro Datei.")
    seen = set()
    for m in months:
        if not isinstance(m, dict):
            raise ExcelError("Export-Eingabe: ungültiger Monat.")
        y, mo = m.get("year"), m.get("month")
        if not isinstance(y, int) or not isinstance(mo, int) or not (1 <= mo <= 12) or not (1900 <= y <= 9999):
            raise ExcelError("Export-Eingabe: ungültiges Jahr/Monat.")
        if (y, mo) in seen:
            raise ExcelError("Export-Eingabe: Monat doppelt angegeben.")
        seen.add((y, mo))
        if not isinstance(m.get("days", []), list):
            raise ExcelError("Export-Eingabe: ungültige Tagesliste.")


def export_workbook(data: dict[str, Any]) -> dict[str, Any]:
    validate_input(data)
    template_path = os.path.abspath(data["templatePath"])
    output_path = os.path.abspath(data["outputPath"])
    if os.path.normcase(template_path) == os.path.normcase(output_path):
        raise ExcelError("Die Vorlage darf nicht überschrieben werden.")
    if not os.path.isfile(template_path):
        raise ExcelError("Excel-Vorlage nicht gefunden.")

    wb = load_workbook(template_path)
    if TEMPLATE_SHEET in wb.sheetnames:
        template = wb[TEMPLATE_SHEET]
    else:
        template = wb.worksheets[0]
    # Druckbereich: Vorlage hat keinen -> auf ihren belegten Bereich (A1:I39) festlegen, damit lange
    # Inhalte (Notizen) keine zusätzliche leere Druckseite erzeugen. Druckbild = Vorlage.
    print_area = template.print_area or template.dimensions
    employee = str(data.get("employeeName") or "").strip()
    months = sorted(data["months"], key=lambda m: (m["year"], m["month"]))

    # Zuerst alle Kopien aus dem unveränderten Vorlagenblatt erzeugen, dann befüllen.
    sheets: list[Worksheet] = [template]
    for m in months[1:]:
        sheets.append(copy_template_sheet(wb, template, sheet_title(m["year"], m["month"])))
    rename_sheet(wb, template, sheet_title(months[0]["year"], months[0]["month"]))

    cached_by_sheet: list[dict[str, float]] = []
    for idx, (ws, m) in enumerate(zip(sheets, months)):
        year, month = m["year"], m["month"]
        cached: dict[str, float] = {}
        cached_by_sheet.append(cached)
        fill_header(ws, employee, year, month)
        last_day = calendar.monthrange(year, month)[1]
        for day in m.get("days", []):
            if not isinstance(day, dict):
                raise ExcelError("Export-Eingabe: ungültiger Tag.")
            if parse_iso_date(day.get("date")).day > last_day:  # pragma: no cover - fromisoformat prüft bereits
                continue
            fill_day(ws, day, year, month, cached)
        for r in range(FIRST_DAY_ROW, FIRST_DAY_ROW + 31):
            ws.row_dimensions[r].height = DAY_ROW_HEIGHT
        reset_view(ws, selected=(idx == 0))
        ws.print_area = str(print_area).split("!")[-1].replace("$", "")

    # Blattreihenfolge chronologisch (Vorlagenblatt ist bereits das erste)
    wb._sheets = sheets + [s for s in wb._sheets if s not in sheets]
    wb.active = 0

    os.makedirs(os.path.dirname(output_path) or ".", exist_ok=True)
    tmp_path = output_path + ".tmp"
    wb.save(tmp_path)
    try:
        postprocess(tmp_path, output_path, template_path, cached_by_sheet)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
    return {"ok": True, "sheets": [s.title for s in sheets], "outputPath": output_path}


def main(argv: list[str] | None = None) -> int:
    try:
        raw = sys.stdin.buffer.read()
        data = json.loads(raw.decode("utf-8"))
        result = export_workbook(data)
        write_stream(sys.stdout, json.dumps(result, ensure_ascii=False))
        return 0
    except ExcelError as exc:
        write_stream(sys.stderr, f"EXCEL_ERROR: {exc}\n")
        return 2
    except json.JSONDecodeError:
        write_stream(sys.stderr, "EXCEL_ERROR: Ungültiges JSON auf stdin.\n")
        return 2
    except Exception as exc:  # noqa: BLE001 - keine Daten ausgeben, nur Typ
        write_stream(sys.stderr, f"INTERNAL_ERROR: {type(exc).__name__}\n")
        return 1


if __name__ == "__main__":
    sys.exit(main())
