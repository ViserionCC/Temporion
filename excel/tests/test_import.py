"""Tests für den Import der Alt-Dateien (Arbeitszeiten_20xx.xlsx) und eigener Exporte."""
from __future__ import annotations

import datetime as dt
import json
import re
from pathlib import Path

import pytest
from openpyxl import Workbook

from azb_excel import export as ex
from azb_excel import importer as im
from azb_excel.common import ExcelError
from conftest import OLD_2025, OLD_2026, TEMPLATE, run_cli

HHMM = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
ABSENCE_TYPES = {"vacation", "sick", "doctor", "holiday", "comp_time", "other"}

pytestmark = pytest.mark.filterwarnings("ignore::UserWarning")


def assert_valid_day_input(day: dict) -> None:
    """Prüft die Struktur gemäß shared/src/types.ts (DayInput) und die Regeln aus validateDayInput."""
    dt.date.fromisoformat(day["date"])
    inp = day["input"]
    assert set(inp) == {"intervals", "breakMode", "breaks", "breakMinutes", "note", "absence"}
    assert inp["breakMode"] == "none" and inp["breaks"] == [] and inp["breakMinutes"] == 0
    assert isinstance(inp["note"], str) and len(inp["note"]) <= 2000
    assert not inp["note"].startswith("="), "Formeln dürfen nicht als Notiz übernommen werden"
    assert len(inp["intervals"]) <= 10
    for iv in inp["intervals"]:
        assert HHMM.match(iv["start"]) and HHMM.match(iv["end"]) and iv["start"] != iv["end"]
    a = inp["absence"]
    if a is not None:
        assert a["type"] in ABSENCE_TYPES
        assert a["creditedMinutes"] is None or (isinstance(a["creditedMinutes"], int) and 0 <= a["creditedMinutes"] <= 1440)
        assert isinstance(a["note"], str) and len(a["note"]) <= 500
    assert inp["intervals"] or a is not None or inp["note"].strip()


# Die persönlichen Alt-Dateien liegen nicht im Repository
needs_old_files = pytest.mark.skipif(
    not (OLD_2025.exists() and OLD_2026.exists()), reason="persönliche Alt-Dateien nicht vorhanden",
)


@pytest.fixture(scope="module")
def both():
    return im.import_files([str(OLD_2025), str(OLD_2026)])


@pytest.fixture(scope="module")
def by_date(both):
    return {d["date"]: d["input"] for d in both["days"]}


@needs_old_files
def test_real_files_structure(both):
    days = both["days"]
    assert len(days) > 300
    dates = [d["date"] for d in days]
    assert dates == sorted(dates)
    assert len(dates) == len(set(dates)), "Tage müssen dedupliziert sein"
    for d in days:
        assert_valid_day_input(d)
    # Zeitraum der Alt-Dateien: ab 18.03.2025
    assert dates[0] == "2025-03-18"


@needs_old_files
def test_real_files_plausible_values(by_date):
    assert by_date["2026-03-18"]["intervals"] == [{"start": "08:00", "end": "12:00"}, {"start": "12:30", "end": "16:30"}]
    assert by_date["2026-03-18"]["absence"] is None
    # Freitag nur ein Block
    assert by_date["2026-03-20"]["intervals"] == [{"start": "08:00", "end": "13:30"}]
    # Urlaub mit Gutschrift aus Spalte H
    assert by_date["2026-03-27"]["absence"] == {"type": "vacation", "creditedMinutes": 330, "note": ""}
    assert by_date["2026-03-27"]["intervals"] == []
    # Feiertag -> Gutschrift = Sollzeit (null)
    assert by_date["2026-01-01"]["absence"]["type"] == "holiday"
    assert by_date["2026-01-01"]["absence"]["creditedMinutes"] is None
    # Notiz aus Spalte I, lange Tage
    assert by_date["2025-08-06"]["note"] == "Nemetz 91"
    assert by_date["2025-08-06"]["intervals"] == [{"start": "08:00", "end": "14:00"}, {"start": "15:00", "end": "22:15"}]
    # nur zweiter Block (Samstag)
    assert by_date["2025-11-08"]["intervals"] == [{"start": "18:00", "end": "18:45"}]
    # Wochensummen-Formeln in I werden nicht als Notiz übernommen (Freitag mit =SUM)
    assert by_date["2026-03-20"]["note"] == ""
    # 'FEIERTAG' in Großbuchstaben
    assert by_date["2025-05-01"]["absence"]["type"] == "holiday"
    # Urlaubstage Oktober 2025
    assert all(by_date[f"2025-10-{d:02d}"]["absence"]["type"] == "vacation" for d in (1, 2, 3, 16, 17))
    assert by_date["2025-10-03"]["absence"]["creditedMinutes"] == 330
    assert by_date["2025-10-20"]["absence"]["creditedMinutes"] == 540


@needs_old_files
def test_planned_and_half_entries(both, by_date):
    # Vorbelegte Beginnzeiten ohne Ende (Zukunft) werden übersprungen
    assert "2026-12-21" not in by_date
    assert "2027-01-04" not in by_date
    # Geplanter Urlaub in Spalte D wird als Urlaub übernommen
    assert by_date["2026-12-23"]["absence"]["type"] == "vacation"
    warnings = "\n".join(both["warnings"])
    assert "Dezember2026" in warnings and "unvollständige Zeiten" in warnings
    assert "geplanter Urlaub" in warnings


@needs_old_files
def test_duplicate_month_warning(both):
    assert any("März 2026 ist mehrfach vorhanden" in w for w in both["warnings"])


@needs_old_files
def test_single_file_2025_contains_no_march_2026_data():
    res = im.import_files([str(OLD_2025)])
    dates = {d["date"] for d in res["days"]}
    assert "2026-03-18" not in dates
    assert "2026-02-27" in dates or any(d.startswith("2026-02") for d in dates)
    assert not any("mehrfach" in w for w in res["warnings"])


@needs_old_files
def test_statistik_and_config_ignored():
    res = im.import_files([str(OLD_2026)])
    assert all(not w.startswith("Blatt „Statistik") and not w.startswith("Blatt „Config") for w in res["warnings"])


def test_sheet_name_parsing():
    assert im.parse_sheet_name("Jänner2026") == (2026, 1)
    assert im.parse_sheet_name("März2027") == (2027, 3)
    assert im.parse_sheet_name("Maerz 2026") == (2026, 3)
    assert im.parse_sheet_name("Dezember 2025") == (2025, 12)
    assert im.parse_sheet_name("Statistik") is None
    assert im.parse_sheet_name("Config") is None
    assert im.parse_sheet_name("Foo2026") is None


@pytest.mark.parametrize("value,expected", [
    (dt.time(8, 0), 480), (dt.time(12, 30, 40), 751), (0.5, 720), (1.0, 0), ("8:15", 495), ("08.30", 510),
    ("17:45:00", 1065), (dt.datetime(1899, 12, 30, 7, 5), 425), (dt.timedelta(hours=9), 540), (None, None), ("  ", None),
])
def test_time_parsing(value, expected):
    assert im.to_minutes_of_day(value) == expected


@pytest.mark.parametrize("value", ["URLAUB", "abc", "25:00", -0.1, 3, True])
def test_time_parsing_rejects(value):
    with pytest.raises(im.NotATime):
        im.to_minutes_of_day(value)


def _old_layout_book(path: Path, sheets: dict[str, dict[int, dict[str, object]]]) -> Path:
    wb = Workbook()
    wb.remove(wb.active)
    stat = wb.create_sheet("Statistik")
    stat["A1"] = "Jahr"
    for name, rows in sheets.items():
        ws = wb.create_sheet(name)
        for i, h in enumerate(["Tag", "Wochentag", "Beginn", "Ende", "Pause", "Beginn", "Ende", "Arbeitszeit", "Notizen"]):
            ws.cell(1, i + 1, h)
        for day, cells in rows.items():
            ws.cell(day + 1, 1, day)
            for col, v in cells.items():
                ws[f"{col}{day + 1}"] = v
    wb.create_sheet("Config")["A1"] = "Sheetlist"
    wb.save(path)
    return path


def test_synthetic_variants(tmp_path):
    f = _old_layout_book(tmp_path / "synth.xlsx", {"Jänner2026": {
        5: {"B": "Montag", "C": "8:00", "D": "12:00", "E": "=F6-D6", "F": 0.5, "G": 0.70833333333, "H": "=(G6-F6)+(D6-C6)"},
        6: {"B": "Dienstag", "C": "KRANK", "H": dt.time(8, 0), "I": "Grippe"},
        7: {"B": "Mittwoch", "C": "ZA", "H": dt.time(0, 0)},
        8: {"B": "Donnerstag", "C": "Arzt", "H": dt.time(2, 0)},
        9: {"B": "Freitag", "C": dt.time(8, 0)},                             # halber Eintrag
        12: {"B": "Montag", "C": dt.time(22, 0), "D": dt.time(2, 0)},          # Mitternacht
        13: {"B": "Mittwoch", "C": dt.time(8, 0), "D": dt.time(12, 0)},        # falscher Wochentag (Di)
        14: {"I": "nur Notiz"},
        15: {"I": "=SUM(H2:H9)"},                                              # Formel -> ignorieren
    }, "Februar2026": {30: {"C": dt.time(8, 0), "D": dt.time(9, 0)}}})        # 30.02. existiert nicht
    res = im.import_files([str(f)])
    d = {x["date"]: x["input"] for x in res["days"]}
    for x in res["days"]:
        assert_valid_day_input(x)
    assert d["2026-01-05"]["intervals"] == [{"start": "08:00", "end": "12:00"}, {"start": "12:00", "end": "17:00"}]
    assert d["2026-01-06"]["absence"] == {"type": "sick", "creditedMinutes": 480, "note": ""}
    assert d["2026-01-06"]["note"] == "Grippe"
    assert d["2026-01-07"]["absence"] == {"type": "comp_time", "creditedMinutes": 0, "note": ""}
    assert d["2026-01-08"]["absence"] == {"type": "doctor", "creditedMinutes": 120, "note": ""}
    assert "2026-01-09" not in d
    assert d["2026-01-12"]["intervals"] == [{"start": "22:00", "end": "02:00"}]
    assert d["2026-01-14"]["note"] == "nur Notiz"
    assert "2026-01-15" not in d
    assert not any(k.startswith("2026-02") for k in d)
    w = "\n".join(res["warnings"])
    assert "unvollständige Zeiten" in w and "9." in w
    assert "Wochentag passt nicht" in w and "13." in w
    assert "gehört zu keinem gültigen Datum" in w


def test_conflicting_duplicates_later_file_wins(tmp_path):
    a = _old_layout_book(tmp_path / "a.xlsx", {"März2026": {2: {"C": dt.time(8, 0), "D": dt.time(12, 0)},
                                                            3: {"C": dt.time(9, 0), "D": dt.time(10, 0)}}})
    b = _old_layout_book(tmp_path / "b.xlsx", {"März2026": {2: {"C": dt.time(8, 0), "D": dt.time(12, 0)},
                                                            3: {"C": dt.time(9, 0), "D": dt.time(11, 0)}}})
    res = im.import_files([str(a), str(b)])
    d = {x["date"]: x["input"] for x in res["days"]}
    assert d["2026-03-03"]["intervals"] == [{"start": "09:00", "end": "11:00"}]
    assert len(res["days"]) == 2
    w = "\n".join(res["warnings"])
    assert "mehrfach vorhanden" in w
    assert "03.03.2026: unterschiedliche Einträge" in w
    assert "02.03.2026" not in w  # identische Einträge -> keine Warnung


def test_roundtrip_own_export(tmp_path):
    def wd(date, ivs, **kw):
        base = {"date": date, "hasRecord": True, "intervals": [{"start": s, "end": e} for s, e in ivs],
                "breakMode": "none", "breaks": [], "breakMinutes": 0, "absence": None, "note": "", "holidayName": None}
        base.update(kw)
        gross = sum((int(e[:2]) * 60 + int(e[3:]) - int(s[:2]) * 60 - int(s[3:])) % 1440 for s, e in ivs)
        base.setdefault("netMinutes", gross)
        base["actualMinutes"] = base["netMinutes"] + ((base["absence"] or {}).get("creditedMinutes") or 0)
        return base
    out = tmp_path / "roundtrip.xlsx"
    ex.export_workbook({"templatePath": str(TEMPLATE), "outputPath": str(out), "employeeName": "X", "months": [
        {"year": 2026, "month": 3, "days": [
            wd("2026-03-02", [("08:00", "12:00"), ("12:30", "16:30")], note="Notiz"),
            wd("2026-03-03", [("22:00", "02:00")]),
            wd("2026-03-04", [], absence={"type": "vacation", "creditedMinutes": 480, "note": ""}),
            {"date": "2026-03-05", "hasRecord": False},
        ]},
    ]})
    res = im.import_files([str(out)])
    d = {x["date"]: x["input"] for x in res["days"]}
    assert d["2026-03-02"]["intervals"] == [{"start": "08:00", "end": "12:00"}, {"start": "12:30", "end": "16:30"}]
    assert d["2026-03-02"]["note"] == "Notiz"
    assert d["2026-03-03"]["intervals"] == [{"start": "22:00", "end": "02:00"}]
    # H bleibt bei Urlaub leer -> Gutschrift = Sollzeit des Tages (null)
    assert d["2026-03-04"]["absence"] == {"type": "vacation", "creditedMinutes": None, "note": ""}
    assert "2026-03-05" not in d


def test_invalid_files(tmp_path):
    bad = tmp_path / "bad.xlsx"
    bad.write_bytes(b"PK\x03\x04 kaputt")
    with pytest.raises(ExcelError):
        im.import_files([str(bad)])
    txt = tmp_path / "text.xlsx"
    txt.write_text("hallo")
    with pytest.raises(ExcelError):
        im.import_files([str(txt)])
    with pytest.raises(ExcelError):
        im.import_files([])


def test_no_month_sheets_warning(tmp_path):
    wb = Workbook()
    wb.active.title = "Daten"
    p = tmp_path / "leer.xlsx"
    wb.save(p)
    res = im.import_files([str(p)])
    assert res["days"] == []
    assert any("keine Monatsblätter" in w for w in res["warnings"])


def test_cli_import(tmp_path):
    path = _old_layout_book(tmp_path / "alt.xlsx", {"März2026": {18: {"C": "08:00", "D": "12:00"}}})
    res = run_cli(["import", str(path)])
    assert res.returncode == 0, res.stderr.decode("utf-8", "replace")
    data = json.loads(res.stdout.decode("utf-8"))
    assert {"days", "warnings"} <= set(data)
    assert any(d["date"] == "2026-03-18" for d in data["days"])
    res = run_cli(["import", str(TEMPLATE.parent / "gibt_es_nicht.xlsx")])
    assert res.returncode == 2 and b"EXCEL_ERROR" in res.stderr
