"""
Import der bisherigen Aufzeichnungen (Format "Arbeitszeiten_20xx.xlsx") und eigener Exporte.

Aufruf:  python3 -m azb_excel.importer DATEI.xlsx [DATEI2.xlsx …]      (aus dem Verzeichnis excel/)
         python excel/azb_excel/cli.py import DATEI.xlsx [DATEI2.xlsx …]

Ausgabe (stdout, UTF-8 JSON):
  { "days": [ { "date": "2026-03-18", "input": DayInput } ], "warnings": [ "…" ] }

DayInput entspricht shared/src/types.ts:
  { intervals: [{start,end}], breakMode: 'none', breaks: [], breakMinutes: 0, note: str,
    absence: null | { type, creditedMinutes, note } }

Regeln: siehe docs/EXCEL.md, Abschnitt "Import".
"""
from __future__ import annotations

import calendar
import datetime as dt
import json
import os
import re
import sys
import zipfile
from dataclasses import dataclass, field
from typing import Any

from openpyxl import load_workbook

from .common import DAY_MINUTES, MONTH_NAMES_DE, WEEKDAY_LONG_DE, WEEKDAY_SHORT_DE, ExcelError, write_stream

# Schutz vor manipulierten Dateien (Zip-Bombe)
MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024
MAX_ZIP_ENTRIES = 2000
MAX_NOTE = 2000
MAX_ABSENCE_NOTE = 500

_MONTHS = {
    "jänner": 1, "jaenner": 1, "januar": 1, "jan": 1,
    "februar": 2, "feber": 2, "feb": 2,
    "märz": 3, "maerz": 3, "mär": 3, "mrz": 3,
    "april": 4, "apr": 4,
    "mai": 5,
    "juni": 6, "jun": 6,
    "juli": 7, "jul": 7,
    "august": 8, "aug": 8,
    "september": 9, "sep": 9, "sept": 9,
    "oktober": 10, "okt": 10,
    "november": 11, "nov": 11,
    "dezember": 12, "dez": 12,
}
_SHEET_RE = re.compile(r"^\s*([A-Za-zÄÖÜäöü]+)\.?\s*[-_ ]?\s*(\d{4})\s*$")

ABSENCE_KEYWORDS = {
    "URLAUB": "vacation",
    "FEIERTAG": "holiday",
    "KRANK": "sick",
    "KRANKENSTAND": "sick",
    "ARZT": "doctor",
    "ARZTBESUCH": "doctor",
    "ZA": "comp_time",
    "ZEITAUSGLEICH": "comp_time",
    "ABWESEND": "other",
}
_WEEKDAY_NAMES = {name.lower(): i for i, name in enumerate(WEEKDAY_LONG_DE)}
_WEEKDAY_NAMES.update({name.lower(): i for i, name in enumerate(WEEKDAY_SHORT_DE)})

_TIME_TEXT_RE = re.compile(r"^\s*(\d{1,2})[:.](\d{2})(?::(\d{2}))?\s*(?:h|uhr)?\s*$", re.I)


def parse_sheet_name(name: str) -> tuple[int, int] | None:
    m = _SHEET_RE.match(name)
    if not m:
        return None
    month = _MONTHS.get(m.group(1).lower())
    if not month:
        return None
    return int(m.group(2)), month


# ---------------------------------------------------------------------------------------------
# Zellwerte interpretieren
# ---------------------------------------------------------------------------------------------
class NotATime(Exception):
    pass


def to_minutes_of_day(v: Any) -> int | None:
    """Uhrzeit-Zelle -> Minuten 0..1439. None = leer. NotATime bei Text, der keine Uhrzeit ist."""
    if v is None:
        return None
    if isinstance(v, str) and not v.strip():
        return None
    if isinstance(v, dt.datetime):
        secs = v.hour * 3600 + v.minute * 60 + v.second + v.microsecond / 1e6
    elif isinstance(v, dt.time):
        secs = v.hour * 3600 + v.minute * 60 + v.second + v.microsecond / 1e6
    elif isinstance(v, dt.timedelta):
        secs = v.total_seconds() % 86400
    elif isinstance(v, bool):
        raise NotATime()
    elif isinstance(v, (int, float)):
        if v < 0 or v >= 2:
            raise NotATime()
        frac = float(v) % 1.0
        if v >= 1 and frac == 0:
            return 0  # 24:00
        secs = frac * 86400
    elif isinstance(v, str):
        m = _TIME_TEXT_RE.match(v)
        if not m:
            raise NotATime()
        h, mi, s = int(m.group(1)), int(m.group(2)), int(m.group(3) or 0)
        if h > 24 or mi > 59 or (h == 24 and (mi or s)):
            raise NotATime()
        secs = (h % 24) * 3600 + mi * 60 + s
    else:
        raise NotATime()
    return int(round(secs / 60.0)) % DAY_MINUTES


def to_duration_minutes(v: Any, decimal_hours: bool = False) -> int | None:
    """Dauer-Zelle (Gutschrift in H) -> Minuten. None = leer/unlesbar."""
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, dt.timedelta):
        return int(round(v.total_seconds() / 60.0))
    if isinstance(v, dt.datetime):
        # Excel-Epoche 1899-12-30: Dauer = Abstand zur Epoche
        delta = v - dt.datetime(1899, 12, 30)
        return int(round(delta.total_seconds() / 60.0))
    if isinstance(v, dt.time):
        return v.hour * 60 + v.minute + int(round(v.second / 60.0))
    if isinstance(v, (int, float)):
        # Eigene Exporte: Dezimalstunden (8 / 5,5); Alt-Dateien: Bruchteil eines Tages
        return int(round(float(v) * (60 if decimal_hours else DAY_MINUTES)))
    if isinstance(v, str):
        m = re.match(r"^\s*(\d{1,3})[:.](\d{2})\s*$", v)
        if m:
            return int(m.group(1)) * 60 + int(m.group(2))
    return None


def hhmm(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def is_formula(v: Any) -> bool:
    return isinstance(v, str) and v.startswith("=")


# ---------------------------------------------------------------------------------------------
# Layout-Erkennung
# ---------------------------------------------------------------------------------------------
@dataclass
class Layout:
    name: str
    first_row: int  # Zeile für Tag 1


def detect_layout(ws) -> Layout | None:
    a1 = str(ws["A1"].value or "").strip().lower()
    a2 = str(ws["A2"].value or "").strip().lower()
    if a1 == "tag":
        return Layout("alt", 2)          # Arbeitszeiten_20xx.xlsx: Kopf in Zeile 1
    if a2 == "tag" and "arbeitszeit" in a1:
        return Layout("vorlage", 3)      # eigener Export / Vorlage: Kopf in Zeile 2
    return None


# ---------------------------------------------------------------------------------------------
# Import
# ---------------------------------------------------------------------------------------------
@dataclass
class ParsedDay:
    date: str
    input: dict[str, Any]
    source: str


@dataclass
class ImportResult:
    days: dict[str, ParsedDay] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)


def check_zip(path: str) -> None:
    try:
        with zipfile.ZipFile(path) as z:
            infos = z.infolist()
            if len(infos) > MAX_ZIP_ENTRIES:
                raise ExcelError("Die Datei enthält zu viele Bestandteile.")
            total = sum(i.file_size for i in infos)
            if total > MAX_UNCOMPRESSED_BYTES:
                raise ExcelError("Die Datei ist entpackt zu groß.")
            if "[Content_Types].xml" not in z.namelist():
                raise ExcelError("Die Datei ist keine gültige Excel-Datei (.xlsx).")
    except zipfile.BadZipFile as exc:
        raise ExcelError("Die Datei ist keine gültige Excel-Datei (.xlsx).") from exc


def _absence_type(text: str) -> str:
    key = re.sub(r"\s+", "", text.strip().upper())
    return ABSENCE_KEYWORDS.get(key, "other")


def _day_input_equal(a: dict[str, Any], b: dict[str, Any]) -> bool:
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def parse_sheet(ws, ws_values, year: int, month: int, label: str, result_days: list[ParsedDay],
                warnings: list[str]) -> None:
    layout = detect_layout(ws)
    if layout is None:
        warnings.append(f"Blatt „{ws.title}“: unbekannter Aufbau – übersprungen.")
        return
    last_day = calendar.monthrange(year, month)[1]
    half_entries: list[int] = []
    weekday_mismatch: list[int] = []
    planned_vacation: list[int] = []
    unreadable: list[str] = []
    h_mismatch: list[int] = []

    for day in range(1, 32):
        r = layout.first_row + day - 1
        cells = {c: ws[f"{c}{r}"].value for c in "ABCDEFGHI"}
        vals = {c: ws_values[f"{c}{r}"].value for c in "CDFGH"}
        relevant = [cells[c] for c in "CDFGI"] + [cells["H"]]
        if day > last_day:
            if any(v is not None and not is_formula(v) for v in relevant):
                warnings.append(f"Blatt „{ws.title}“: Zeile {r} gehört zu keinem gültigen Datum – ignoriert.")
            continue
        date = dt.date(year, month, day)

        # Plausibilität Tag/Wochentag
        a = cells["A"]
        if isinstance(a, (int, float)) and not isinstance(a, bool) and int(a) != day:
            warnings.append(f"Blatt „{ws.title}“: Zeile {r} enthält Tag {a}, erwartet {day}.")
        b = cells["B"]
        if isinstance(b, str) and b.strip().lower() in _WEEKDAY_NAMES:
            if _WEEKDAY_NAMES[b.strip().lower()] != date.weekday():
                weekday_mismatch.append(day)

        absence_text: str | None = None
        absence_from_d = False
        times: dict[str, int | None] = {}
        for col in "CDFG":
            raw = cells[col]
            v = vals[col] if is_formula(raw) else raw
            try:
                times[col] = to_minutes_of_day(v)
            except NotATime:
                times[col] = None
                if isinstance(v, str) and v.strip() and absence_text is None and col in "CD":
                    absence_text = v.strip()
                    absence_from_d = col == "D"
                elif v is not None:
                    unreadable.append(f"{day}.{col}")

        intervals: list[dict[str, str]] = []
        pairs = (("C", "D"), ("F", "G"))
        for s_col, e_col in pairs:
            s, e = times[s_col], times[e_col]
            if s is None and e is None:
                continue
            if s is None or e is None:
                # Absenztext in C mit leerem D ist kein halber Eintrag
                if not (absence_text and s_col == "C"):
                    half_entries.append(day)
                continue
            if s == e:
                half_entries.append(day)
                continue
            intervals.append({"start": hhmm(s), "end": hhmm(e)})

        note_raw = cells["I"]
        note = ""
        if isinstance(note_raw, str) and not is_formula(note_raw):
            note = note_raw.strip()
        elif isinstance(note_raw, (int, float)) and not isinstance(note_raw, bool):
            note = str(note_raw)
        if layout.name == "vorlage" and note.startswith("Pausen: "):
            note = ""

        absence = None
        if absence_text:
            a_type = _absence_type(absence_text)
            h_raw = cells["H"]
            h_val = vals["H"] if is_formula(h_raw) else h_raw
            credited = to_duration_minutes(h_val, layout.name == "vorlage") if not intervals else None
            if credited is not None and not (0 <= credited <= DAY_MINUTES):
                credited = None
            if a_type == "holiday":
                # Feiertage: Gutschrift = Sollzeit des Tages (null). Bei automatisch erkannten
                # gesetzlichen Feiertagen ist das Soll 0 – sonst würde die Gutschrift doppelt zählen.
                credited = None
            a_note = absence_text if a_type == "other" else ""
            absence = {"type": a_type, "creditedMinutes": credited, "note": a_note[:MAX_ABSENCE_NOTE]}
            if absence_from_d:
                planned_vacation.append(day)

        if not intervals and absence is None and not note:
            continue

        # Plausibilität: gespeichertes Ergebnis in H vs. Summe der Intervalle
        if intervals and absence is None:
            h_raw = cells["H"]
            h_val = vals["H"] if is_formula(h_raw) else h_raw
            h_min = to_duration_minutes(h_val, layout.name == "vorlage")
            calc = sum((to_min(iv["end"]) - to_min(iv["start"])) % DAY_MINUTES for iv in intervals)
            if h_min is not None and h_min >= 0 and abs(h_min - calc) > 1:
                h_mismatch.append(day)

        day_input = {
            "intervals": intervals,
            "breakMode": "none",
            "breaks": [],
            "breakMinutes": 0,
            "note": note[:MAX_NOTE],
            "absence": absence,
        }
        result_days.append(ParsedDay(date.isoformat(), day_input, label))

    def days_txt(days: list[int]) -> str:
        return ", ".join(f"{d}." for d in days)

    if half_entries:
        warnings.append(
            f"Blatt „{ws.title}“: unvollständige Zeiten (Beginn oder Ende fehlt) am {days_txt(sorted(set(half_entries)))}"
            " – diese Zeitangaben wurden übersprungen."
        )
    if weekday_mismatch:
        warnings.append(f"Blatt „{ws.title}“: Wochentag passt nicht zum Datum am {days_txt(weekday_mismatch)} – bitte prüfen.")
    if planned_vacation:
        warnings.append(
            f"Blatt „{ws.title}“: geplanter Urlaub (Spalte D) am {days_txt(planned_vacation)} – als Urlaub übernommen."
        )
    if unreadable:
        warnings.append(f"Blatt „{ws.title}“: nicht lesbare Zeitangaben ({', '.join(unreadable)}) – ignoriert.")
    if h_mismatch:
        warnings.append(
            f"Blatt „{ws.title}“: gespeicherte Tagesarbeitszeit (Spalte H) weicht am {days_txt(h_mismatch)}"
            " von den Zeiten ab – übernommen werden die Zeiten."
        )


def to_min(s: str) -> int:
    h, m = s.split(":")
    return int(h) * 60 + int(m)


def import_files(paths: list[str]) -> dict[str, Any]:
    if not paths:
        raise ExcelError("Keine Datei angegeben.")
    result = ImportResult()
    seen_months: dict[tuple[int, int], str] = {}
    for idx, path in enumerate(paths):
        if not os.path.isfile(path):
            raise ExcelError("Datei nicht gefunden.")
        check_zip(path)
        label = f"Datei {idx + 1}" if len(paths) > 1 else "Datei"
        try:
            wb = load_workbook(path, data_only=False)
            wb_values = load_workbook(path, data_only=True)
        except Exception as exc:  # noqa: BLE001
            raise ExcelError("Die Excel-Datei konnte nicht gelesen werden.") from exc

        month_sheets = 0
        for ws in wb.worksheets:
            ym = parse_sheet_name(ws.title)
            if ym is None:
                continue  # Statistik, Config, sonstige Blätter
            month_sheets += 1
            year, month = ym
            src = f"{label}, Blatt „{ws.title}“"
            if ym in seen_months:
                result.warnings.append(
                    f"{MONTH_NAMES_DE[month - 1]} {year} ist mehrfach vorhanden ({seen_months[ym]} und {src}) – "
                    "Tage werden zusammengeführt."
                )
            else:
                seen_months[ym] = src
            parsed: list[ParsedDay] = []
            parse_sheet(ws, wb_values[ws.title], year, month, src, parsed, result.warnings)
            for p in parsed:
                prev = result.days.get(p.date)
                if prev is None:
                    result.days[p.date] = p
                elif _day_input_equal(prev.input, p.input):
                    continue
                else:
                    result.warnings.append(
                        f"{_de_date(p.date)}: unterschiedliche Einträge in {prev.source} und {p.source} – "
                        f"Eintrag aus {p.source} übernommen."
                    )
                    result.days[p.date] = p
        if month_sheets == 0:
            result.warnings.append(f"{label}: keine Monatsblätter (z. B. „Jänner2026“) gefunden.")

    days = [{"date": d, "input": result.days[d].input} for d in sorted(result.days)]
    return {"days": days, "warnings": result.warnings}


def _de_date(iso: str) -> str:
    y, m, d = iso.split("-")
    return f"{d}.{m}.{y}"


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    try:
        out = import_files(args)
        write_stream(sys.stdout, json.dumps(out, ensure_ascii=False))
        return 0
    except ExcelError as exc:
        write_stream(sys.stderr, f"EXCEL_ERROR: {exc}\n")
        return 2
    except Exception as exc:  # noqa: BLE001 - keine Daten ausgeben
        write_stream(sys.stderr, f"INTERNAL_ERROR: {type(exc).__name__}\n")
        return 1


if __name__ == "__main__":
    sys.exit(main())
