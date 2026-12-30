"""
Freie Vorlagen: Excel-Datei des Benutzers + Zuordnung (Spalten/Zellen) -> befüllte Datei.

  cli.py custom-inspect DATEI.xlsx [BLATT]   -> JSON { sheets: [...], grid: {...} } (Vorschau)
  cli.py custom-export  < eingabe.json       -> schreibt outputPath

Sicherheit: Die Datei ist nicht vertrauenswürdig. Es werden keine Makros (keep_vba=False) und keine externen
Verknüpfungen (keep_links=False) übernommen, Zip-Größe/-Anzahl werden vorab begrenzt, und alle geschriebenen
Texte werden als reiner Text gespeichert (nie als Formel).
"""
from __future__ import annotations

import calendar
import datetime as dt
import json
import os
import re
import sys
import zipfile
from typing import Any

from openpyxl import load_workbook
from openpyxl.utils import column_index_from_string, get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

from azb_excel.common import (
    MONTH_NAMES_DE, WEEKDAY_SHORT_DE, ExcelError, minutes_to_time, parse_hhmm, parse_iso_date, write_stream,
)
from azb_excel.export import ABSENCE_TEXT, copy_template_sheet, rename_sheet, sheet_title
from azb_excel.sheets import clear_values, extend_rows, find_footer

MAX_UNCOMPRESSED = 60 * 1024 * 1024
MAX_ENTRIES = 3000
MAX_ROW = 100000
GRID_ROWS = 45
GRID_COLS = 20
MAX_MONTHS = 240
MAX_IMAGE_PIXELS = 20_000_000

FIELDS = [
    "date", "weekday", "start1", "end1", "start2", "end2", "start3", "end3",
    "breakMinutes", "netHours", "netTime", "actualHours", "targetHours", "diffHours", "absence", "holiday", "note",
]
# Spalten, in denen eine Beschriftung (z. B. "Summe") das Ende der Tabelle anzeigt
VALUE_FIELDS = ("date", "breakMinutes", "netHours", "netTime", "actualHours", "targetHours", "diffHours")
HEADER_KINDS = ["employeeName", "monthLabel", "year", "periodLabel", "text"]
_COL_RE = re.compile(r"^[A-Z]{1,3}$")
_CELL_RE = re.compile(r"^[A-Z]{1,3}[1-9][0-9]{0,5}$")


def check_zip(path: str) -> None:
    try:
        with zipfile.ZipFile(path) as z:
            infos = z.infolist()
            if len(infos) > MAX_ENTRIES or sum(i.file_size for i in infos) > MAX_UNCOMPRESSED:
                raise ExcelError("Die Excel-Datei ist zu groß oder ungewöhnlich aufgebaut.")
            names = {i.filename.lower() for i in infos}
            if "xl/workbook.xml" not in names:
                raise ExcelError("Die Datei ist keine gültige Excel-Arbeitsmappe (.xlsx).")
            if any("vbaproject" in n for n in names):
                raise ExcelError("Dateien mit Makros (.xlsm) sind nicht erlaubt.")
    except zipfile.BadZipFile as exc:
        raise ExcelError("Die Datei ist keine gültige Excel-Datei (.xlsx).") from exc


def open_workbook(path: str):
    check_zip(path)
    try:
        from PIL import Image

        Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS  # Bilder aus fremden Dateien begrenzen
        return load_workbook(path, keep_vba=False, keep_links=False)
    except Exception as exc:  # noqa: BLE001
        raise ExcelError("Die Excel-Datei konnte nicht gelesen werden.") from exc


def _show(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, (dt.datetime, dt.date, dt.time)):
        return v.isoformat()
    return str(v)[:40]


def inspect(path: str, sheet: str | None) -> dict[str, Any]:
    wb = open_workbook(path)
    names = list(wb.sheetnames)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb.worksheets[0]
    cols = min(max(ws.max_column or 1, 1), GRID_COLS)
    rows = min(max(ws.max_row or 1, 1), GRID_ROWS)
    grid = [[_show(ws.cell(row=r, column=c).value) for c in range(1, cols + 1)] for r in range(1, rows + 1)]
    return {
        "sheets": names,
        "sheet": ws.title,
        "maxRow": ws.max_row or 0,
        "maxCol": ws.max_column or 0,
        "columns": [get_column_letter(c) for c in range(1, cols + 1)],
        "grid": grid,
    }


def validate_mapping(m: Any) -> dict[str, Any]:
    if not isinstance(m, dict):
        raise ExcelError("Ungültige Zuordnung.")
    if m.get("layout") not in ("sheetPerMonth", "continuous"):
        raise ExcelError("Ungültiges Layout (sheetPerMonth oder continuous).")
    fr = m.get("firstRow")
    if not isinstance(fr, int) or isinstance(fr, bool) or not 1 <= fr <= MAX_ROW:
        raise ExcelError("Ungültige Startzeile.")
    cols = m.get("columns")
    if not isinstance(cols, dict):
        raise ExcelError("Ungültige Spaltenzuordnung.")
    for k, v in cols.items():
        if k not in FIELDS or not isinstance(v, str) or not _COL_RE.match(v):
            raise ExcelError("Ungültige Spaltenzuordnung.")
        if column_index_from_string(v) > 200:
            raise ExcelError("Ungültige Spaltenzuordnung.")
    if len(set(cols.values())) != len(cols):
        raise ExcelError("Jede Spalte darf nur einem Feld zugeordnet werden.")
    heads = m.get("headerCells", [])
    if not isinstance(heads, list) or len(heads) > 50:
        raise ExcelError("Ungültige Kopfzellen.")
    for h in heads:
        if not isinstance(h, dict) or h.get("kind") not in HEADER_KINDS or not _CELL_RE.match(str(h.get("cell", ""))):
            raise ExcelError("Ungültige Kopfzellen.")
        if h["kind"] == "text" and not isinstance(h.get("text", ""), str):
            raise ExcelError("Ungültige Kopfzellen.")
    if not isinstance(m.get("sheetName", ""), str):
        raise ExcelError("Ungültiger Blattname.")
    return m


def _safe_text(ws: Worksheet, ref: str, text: str) -> None:
    try:
        cell = ws[ref]
        cell.value = text[:2000]
        cell.data_type = "s"  # nie als Formel interpretieren
    except AttributeError as exc:  # verbundene Zelle (nur lesbar)
        raise ExcelError(f"Zelle {ref} liegt in einer verbundenen Zelle. Bitte die linke obere Zelle wählen.") from exc


def _set_value(ws: Worksheet, ref: str, value: Any, number_format: str | None = None) -> None:
    try:
        cell = ws[ref]
        cell.value = value
        if number_format and cell.number_format == "General":
            cell.number_format = number_format
    except AttributeError as exc:
        raise ExcelError(f"Zelle {ref} liegt in einer verbundenen Zelle. Bitte die linke obere Zelle wählen.") from exc


def _hours(minutes: int) -> float:
    return round(minutes / 60, 2)


def write_day(ws: Worksheet, row: int, day: dict[str, Any], cols: dict[str, str]) -> None:
    d = parse_iso_date(day.get("date"))
    absence = day.get("absence")
    has_data = bool(day.get("hasRecord")) and not (absence and absence.get("type") in ("vacation", "holiday"))
    ivs = day.get("intervals") or []

    def ref(field: str) -> str | None:
        c = cols.get(field)
        return f"{c}{row}" if c else None

    if r := ref("date"):
        _set_value(ws, r, d, "DD.MM.YYYY")
    if r := ref("weekday"):
        _safe_text(ws, r, WEEKDAY_SHORT_DE[d.weekday()])
    for i in range(3):
        for kind, key in (("start", "start"), ("end", "end")):
            r = ref(f"{kind}{i + 1}")
            if r and i < len(ivs):
                _set_value(ws, r, minutes_to_time(parse_hhmm(ivs[i][key])), "HH:MM")
    if r := ref("breakMinutes"):
        if day.get("hasRecord") and int(day.get("breakMinutes") or 0) > 0:
            _set_value(ws, r, int(day["breakMinutes"]), "0")
    if r := ref("netHours"):
        if has_data:
            _set_value(ws, r, _hours(int(day.get("netMinutes") or 0)), "0.00")
    if r := ref("netTime"):
        if has_data:
            _set_value(ws, r, int(day.get("netMinutes") or 0) / 1440, "[h]:mm")
    if r := ref("actualHours"):
        if day.get("hasRecord") and not (absence and absence.get("type") in ("vacation", "holiday")):
            _set_value(ws, r, _hours(int(day.get("actualMinutes") or 0)), "0.00")
    if r := ref("targetHours"):
        _set_value(ws, r, _hours(int(day.get("targetMinutes") or 0)), "0.00")
    if r := ref("diffHours"):
        if day.get("hasRecord"):
            _set_value(ws, r, _hours(int(day.get("diffMinutes") or 0)), "0.00")
    if r := ref("absence"):
        if absence and absence.get("type") in ABSENCE_TEXT:
            _safe_text(ws, r, ABSENCE_TEXT[absence["type"]])
    if r := ref("holiday"):
        if day.get("holidayName"):
            _safe_text(ws, r, str(day["holidayName"]))
    if r := ref("note"):
        parts = [p for p in (str(day.get("note") or ""), str((absence or {}).get("note") or "")) if p]
        if parts:
            _safe_text(ws, r, " | ".join(parts))


def fill_headers(ws: Worksheet, mapping: dict[str, Any], employee: str, label: str, year: str) -> None:
    for h in mapping.get("headerCells", []):
        text = {
            "employeeName": employee, "monthLabel": label, "year": year, "periodLabel": label,
            "text": str(h.get("text", "")),
        }[h["kind"]]
        _safe_text(ws, h["cell"], text)


def export_custom(data: dict[str, Any]) -> dict[str, Any]:
    mapping = validate_mapping(data.get("mapping"))
    template_path = os.path.abspath(data["templatePath"])
    output_path = os.path.abspath(data["outputPath"])
    if os.path.normcase(template_path) == os.path.normcase(output_path):
        raise ExcelError("Die Vorlage darf nicht überschrieben werden.")
    months = sorted(data.get("months") or [], key=lambda m: (m["year"], m["month"]))
    if not months or len(months) > MAX_MONTHS:
        raise ExcelError("Ungültiger Zeitraum.")
    employee = str(data.get("employeeName") or "").strip()
    cols = mapping["columns"]
    wb = open_workbook(template_path)
    name = mapping.get("sheetName") or ""
    template = wb[name] if name in wb.sheetnames else wb.worksheets[0]
    first = mapping["firstRow"]
    footer = find_footer(template, first, cols, VALUE_FIELDS)
    capacity = footer - first if footer else None

    if mapping["layout"] == "sheetPerMonth":
        longest = max(calendar.monthrange(m["year"], m["month"])[1] for m in months)
        if capacity is not None and capacity < longest:
            raise ExcelError(
                f"Die Vorlage hat ab Zeile {first} nur Platz für {capacity} Tage, benötigt werden {longest}. "
                f"Zeile {footer} (z. B. die Summe) würde überschrieben.")
        clear_values(template, first, first + 30 if footer is None else min(first + 30, footer - 1), cols)
        sheets = [template]
        for m in months[1:]:
            sheets.append(copy_template_sheet(wb, template, sheet_title(m["year"], m["month"])))
        rename_sheet(wb, template, sheet_title(months[0]["year"], months[0]["month"]))
        for ws, m in zip(sheets, months):
            label = f"{MONTH_NAMES_DE[m['month'] - 1]} {m['year']}"
            fill_headers(ws, mapping, employee, label, str(m["year"]))
            last = calendar.monthrange(m["year"], m["month"])[1]
            for day in m.get("days", []):
                dnum = parse_iso_date(day.get("date")).day
                if dnum <= last:
                    write_day(ws, first + dnum - 1, day, cols)
    else:
        days = [d for m in months for d in m.get("days", [])]
        if not mapping.get("includeEmptyDays", True):
            days = [d for d in days if d.get("hasRecord") or d.get("holidayName")]
        if first + len(days) > MAX_ROW:
            raise ExcelError("Der Zeitraum ist für diese Vorlage zu groß.")
        if capacity is not None and len(days) > capacity:
            raise ExcelError(
                f"Die Vorlage hat Platz für {capacity} Tage, der Zeitraum umfasst {len(days)}. "
                f"Zeile {footer} (z. B. die Summe) würde überschrieben. Bitte einen kürzeren Zeitraum wählen "
                "oder die Tabelle in der Vorlage verlängern.")
        old_last = max(template.max_row or first, first)
        clear_values(template, first, footer - 1 if footer else old_last, cols)
        if first + len(days) - 1 > old_last:
            extend_rows(template, first, old_last, first + len(days) - 1, cols)
        a, b = months[0], months[-1]
        label = (f"{MONTH_NAMES_DE[a['month'] - 1]} {a['year']}" if a is b or (a["year"], a["month"]) == (b["year"], b["month"])
                 else f"{MONTH_NAMES_DE[a['month'] - 1]} {a['year']} – {MONTH_NAMES_DE[b['month'] - 1]} {b['year']}")
        ywhole = str(a["year"]) if a["year"] == b["year"] else f"{a['year']}–{b['year']}"
        fill_headers(template, mapping, employee, label, ywhole)
        for i, day in enumerate(days):
            write_day(template, first + i, day, cols)

    wb.active = 0
    os.makedirs(os.path.dirname(output_path) or ".", exist_ok=True)
    wb.save(output_path)
    return {"ok": True}


def main(argv: list[str]) -> int:
    try:
        if argv and argv[0] == "inspect":
            if len(argv) < 2:
                return 64
            write_stream(sys.stdout, json.dumps(inspect(argv[1], argv[2] if len(argv) > 2 else None), ensure_ascii=False))
            return 0
        data = json.loads(sys.stdin.buffer.read().decode("utf-8"))
        write_stream(sys.stdout, json.dumps(export_custom(data), ensure_ascii=False))
        return 0
    except ExcelError as exc:
        write_stream(sys.stderr, f"EXCEL_ERROR: {exc}\n")
        return 2
    except json.JSONDecodeError:
        write_stream(sys.stderr, "EXCEL_ERROR: Ungültiges JSON auf stdin.\n")
        return 2
    except Exception as exc:  # noqa: BLE001
        write_stream(sys.stderr, f"INTERNAL_ERROR: {type(exc).__name__}\n")
        return 1
