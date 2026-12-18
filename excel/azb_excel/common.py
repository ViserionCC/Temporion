"""Gemeinsame Hilfsfunktionen (Monatsnamen, Uhrzeiten, Fehler)."""
from __future__ import annotations

import datetime as dt
import re

MONTH_NAMES_DE = [
    "Jänner", "Februar", "März", "April", "Mai", "Juni",
    "Juli", "August", "September", "Oktober", "November", "Dezember",
]
WEEKDAY_SHORT_DE = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"]  # Index = date.weekday()
WEEKDAY_LONG_DE = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"]

DAY_MINUTES = 1440
_HHMM_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$|^24:00$")


class ExcelError(Exception):
    """Fachlicher Fehler mit deutscher, für Benutzer geeigneter Meldung (ohne Benutzerdaten)."""


def parse_hhmm(s: str) -> int:
    """'HH:mm' -> Minuten seit 0:00 (0..1440)."""
    if not isinstance(s, str) or not _HHMM_RE.match(s):
        raise ExcelError("Ungültige Uhrzeit im Export-Datensatz.")
    h, m = s.split(":")
    return int(h) * 60 + int(m)


def minutes_to_time(minutes: int) -> dt.time:
    """Minuten -> datetime.time innerhalb eines Tages (24:00 -> 00:00)."""
    m = minutes % DAY_MINUTES
    return dt.time(m // 60, m % 60)


def minutes_to_hhmm(minutes: int) -> str:
    m = minutes % DAY_MINUTES
    return f"{m // 60:02d}:{m % 60:02d}"


def format_duration(minutes: int) -> str:
    """Minuten -> 'H:MM' (z. B. 0:30, 8:00)."""
    sign = "-" if minutes < 0 else ""
    a = abs(int(minutes))
    return f"{sign}{a // 60}:{a % 60:02d}"


def parse_iso_date(s: str) -> dt.date:
    try:
        return dt.date.fromisoformat(s)
    except (TypeError, ValueError) as exc:
        raise ExcelError("Ungültiges Datum im Export-Datensatz.") from exc


def write_stream(stream, text: str) -> None:
    """Schreibt immer UTF-8 (unabhängig von der Konsolen-Codepage unter Windows)."""
    buf = getattr(stream, "buffer", None)
    if buf is not None:
        buf.write(text.encode("utf-8"))
        buf.flush()
    else:  # pragma: no cover - z. B. pytest capsys
        stream.write(text)
        stream.flush()
