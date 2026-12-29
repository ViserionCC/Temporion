"""Tests für den Export in die Originalvorlage."""
from __future__ import annotations

import calendar
from copy import copy
import datetime as dt
import re
import subprocess
import xml.dom.minidom
import zipfile
from pathlib import Path

import pytest
from openpyxl import load_workbook

from azb_excel import export as ex
from azb_excel.common import ExcelError
from conftest import TEMPLATE, dumps, run_cli, sha256, soffice_path

WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"]


# ---------------------------------------------------------------------------------------------
# Hilfen
# ---------------------------------------------------------------------------------------------
def mins(s: str) -> int:
    h, m = s.split(":")
    return int(h) * 60 + int(m)


def work_day(date: str, *ranges: tuple[str, str], note: str = "", break_mode: str = "none",
             breaks: list[tuple[str, str]] | None = None, break_minutes: int = 0,
             absence: dict | None = None) -> dict:
    ivs = [{"start": s, "end": e} for s, e in ranges]
    gross = sum((mins(e) - mins(s)) % 1440 for s, e in ranges)
    explicit = 0
    if break_mode == "duration":
        explicit = break_minutes
    elif break_mode == "intervals":
        explicit = sum((mins(e) - mins(s)) % 1440 for s, e in breaks or [])
    net = gross - explicit
    credited = (absence or {}).get("creditedMinutes") or 0
    return {
        "date": date, "hasRecord": True, "intervals": ivs, "breakMode": break_mode,
        "breaks": [{"start": s, "end": e} for s, e in breaks or []], "breakMinutes": break_minutes,
        "netMinutes": net, "actualMinutes": net + credited, "absence": absence, "note": note,
        "holidayName": None,
    }


def absence_day(date: str, a_type: str, credited: int, note: str = "") -> dict:
    return {
        "date": date, "hasRecord": True, "intervals": [], "breakMode": "none", "breaks": [],
        "breakMinutes": 0, "netMinutes": 0, "actualMinutes": credited,
        "absence": {"type": a_type, "creditedMinutes": credited, "note": note}, "note": "",
        "holidayName": None,
    }


def empty_day(date: str, holiday: str | None = None) -> dict:
    return {"date": date, "hasRecord": False, "holidayName": holiday}


def full_month(year: int, month: int, filled: dict[str, dict]) -> dict:
    days = []
    for d in range(1, calendar.monthrange(year, month)[1] + 1):
        iso = dt.date(year, month, d).isoformat()
        days.append(filled.get(iso, empty_day(iso)))
    return {"year": year, "month": month, "days": days}


def do_export(tmp_name: str, months: list[dict], output_dir: Path, employee: str = "Max Muster") -> Path:
    out = output_dir / tmp_name
    if out.exists():
        out.unlink()
    res = ex.export_workbook({
        "templatePath": str(TEMPLATE), "outputPath": str(out), "employeeName": employee, "months": months,
    })
    assert res["ok"] is True
    assert out.exists()
    return out


def eval_h_formula(ws, ref: str) -> int:
    """Mini-Auswerter für die erzeugten H-Formeln (MOD/TIME) – Ergebnis in Minuten."""
    f = ws[ref].value
    assert isinstance(f, str) and f.startswith("=")
    total = 0.0
    for sign, a, b in re.findall(r"([+-]?)MOD\(([A-Z]+\d+)-([A-Z]+\d+),1\)", f):
        def val(r):
            v = ws[r].value
            if v is None:
                return 0.0
            return (v.hour * 60 + v.minute) / 1440
        total += (val(a) - val(b)) % 1
    for sign, x in re.findall(r"([+-])TIME\(0,(\d+),0\)", f):
        t = (int(x) % 1440) / 1440
        total += t if sign == "+" else -t
    return round(total * 1440)


def as_minutes(v) -> int | None:
    """Liest eine Dauer (openpyxl liefert time/timedelta/float je nach Zahlenformat) in Minuten."""
    if v is None:
        return None
    if isinstance(v, dt.timedelta):
        return round(v.total_seconds() / 60)
    if isinstance(v, dt.time):
        return v.hour * 60 + v.minute
    if isinstance(v, dt.datetime):
        return round((v - dt.datetime(1899, 12, 30)).total_seconds() / 60)
    return round(float(v) * 60)  # Dezimalstunden


def cached_value(path: Path, sheet_index: int, ref: str) -> float | None:
    with zipfile.ZipFile(path) as z:
        xml_text = z.read(f"xl/worksheets/sheet{sheet_index + 1}.xml").decode("utf-8")
    m = re.search(rf'<c r="{ref}"[^>]*>\s*<f>[^<]*</f>\s*<v>([^<]*)</v>', xml_text)
    return float(m.group(1)) if m else None


STYLE_ATTRS = ("font", "border", "fill", "protection")


def assert_layout_equal(ws, tpl, *, allow_alignment: set[str] = frozenset(),
                        allow_numfmt: set[str] = frozenset(), allow_value: set[str] = frozenset()):
    for row in tpl.iter_rows(min_row=1, max_row=39, min_col=1, max_col=9):
        for t in row:
            c = ws[t.coordinate]
            for attr in STYLE_ATTRS:
                assert copy(getattr(c, attr)) == copy(getattr(t, attr)), f"{ws.title}!{t.coordinate}: {attr} verändert"
            if c.value is not None and t.column_letter in "CDEFGH" and 3 <= t.row <= 33:
                # befüllte Zahlenzellen sind zentriert, sonst bleibt die Ausrichtung unverändert
                a, b = copy(c.alignment), copy(t.alignment)
                assert a.horizontal == "center", f"{ws.title}!{t.coordinate}: nicht zentriert"
                assert (a.vertical, a.text_rotation, a.indent) == (b.vertical, b.text_rotation, b.indent)
            elif t.coordinate not in allow_alignment and not (t.coordinate in allow_value and t.column_letter == "I"):
                assert copy(c.alignment) == copy(t.alignment), f"{ws.title}!{t.coordinate}: Ausrichtung verändert"
            else:
                # erlaubt ist nur "An Zellgröße anpassen" (+ Zentrierung in E)
                a, b = copy(c.alignment), copy(t.alignment)
                assert a.vertical == b.vertical and a.text_rotation == b.text_rotation and a.indent == b.indent
                if c.value is not None and t.column_letter != "E":
                    assert a.shrink_to_fit is True, f"{ws.title}!{t.coordinate}: shrinkToFit fehlt"
            if t.coordinate not in allow_numfmt:
                assert c.number_format == t.number_format, f"{ws.title}!{t.coordinate}: Zahlenformat verändert"
            if t.coordinate not in allow_value:
                assert c.value == t.value, f"{ws.title}!{t.coordinate}: Wert verändert ({c.value!r})"
    # Spaltenbreiten / Zeilenhöhen
    for key, dim in tpl.column_dimensions.items():
        d = ws.column_dimensions[key]
        assert (d.width, d.min, d.max, d.customWidth, d.hidden) == (dim.width, dim.min, dim.max, dim.customWidth, dim.hidden)
    for r in range(1, 40):
        expected = 18.4 if 3 <= r <= 33 else tpl.row_dimensions[r].height  # Tageszeilen bewusst höher (Druckbild)
        assert ws.row_dimensions[r].height == expected, f"Zeilenhöhe {r}"
    assert ws.sheet_format.defaultRowHeight == tpl.sheet_format.defaultRowHeight
    assert ws.sheet_format.defaultColWidth == tpl.sheet_format.defaultColWidth
    # Druck / Seite
    for attr in ("orientation", "paperSize", "scale", "fitToWidth", "fitToHeight", "pageOrder",
                 "firstPageNumber", "useFirstPageNumber", "horizontalDpi", "verticalDpi", "blackAndWhite", "draft"):
        assert getattr(ws.page_setup, attr) == getattr(tpl.page_setup, attr), f"page_setup.{attr}"
    for attr in ("left", "right", "top", "bottom", "header", "footer"):
        assert getattr(ws.page_margins, attr) == getattr(tpl.page_margins, attr), f"page_margins.{attr}"
    for attr in ("horizontalCentered", "verticalCentered", "headings", "gridLines", "gridLinesSet"):
        assert getattr(ws.print_options, attr) == getattr(tpl.print_options, attr), f"print_options.{attr}"
    assert ws.sheet_properties.pageSetUpPr.fitToPage == tpl.sheet_properties.pageSetUpPr.fitToPage
    assert ws.oddFooter.center.text == tpl.oddFooter.center.text == "&D &F"
    assert ws.oddFooter.center.font == tpl.oddFooter.center.font
    assert ws.oddFooter.center.size == tpl.oddFooter.center.size
    assert ws.oddHeader.center.text == tpl.oddHeader.center.text
    # Vorlage ohne Druckbereich -> Export legt ihn auf den belegten Bereich der Vorlage fest
    assert not tpl.print_area and tpl.dimensions == "A1:I39"
    assert ws.print_area == f"'{ws.title}'!$A$1:$I$39"
    assert set(map(str, ws.merged_cells.ranges)) == set(map(str, tpl.merged_cells.ranges))
    assert ws.sheet_view.showGridLines == tpl.sheet_view.showGridLines
    assert ws.sheet_view.zoomScale == tpl.sheet_view.zoomScale


def raw_header_footer(path: Path, member: str) -> str:
    with zipfile.ZipFile(path) as z:
        text = z.read(member).decode("utf-8")
    return re.search(r"<headerFooter\b.*?</headerFooter>", text, re.S).group(0)


@pytest.fixture(scope="module")
def tpl_ws():
    return load_workbook(TEMPLATE)["Tabelle1"]


# ---------------------------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------------------------
def test_month_export_values_and_formulas(output_dir, tpl_ws):
    filled = {
        "2026-03-18": work_day("2026-03-18", ("08:00", "12:00"), ("12:30", "16:30"), note="Projekt A"),
        "2026-03-20": work_day("2026-03-20", ("08:00", "13:30")),
        "2026-03-27": absence_day("2026-03-27", "vacation", 330),
    }
    before = sha256(TEMPLATE)
    out = do_export("month_2026-03.xlsx", [full_month(2026, 3, filled)], output_dir)
    assert sha256(TEMPLATE) == before

    wb = load_workbook(out)
    assert wb.sheetnames == ["März 2026"]
    ws = wb["März 2026"]
    assert ws["F1"].value == "DN:"
    assert ws["G1"].value == "Max Muster"
    assert ws["I1"].value == "Monat: März 2026"
    assert ws["A1"].value == tpl_ws["A1"].value

    # Wochentage für alle Tage des Monats, Tagesnummern unverändert
    for d in range(1, 32):
        r = ex.day_row(d)
        assert ws[f"A{r}"].value == d
        assert ws[f"B{r}"].value == WEEKDAYS[dt.date(2026, 3, d).weekday()]

    r = ex.day_row(18)
    assert ws[f"C{r}"].value == dt.time(8, 0)
    assert ws[f"D{r}"].value == dt.time(12, 0)
    assert ws[f"E{r}"].value == 30
    assert ws[f"F{r}"].value == dt.time(12, 30)
    assert ws[f"G{r}"].value == dt.time(16, 30)
    assert ws[f"H{r}"].value == f"=ROUND((MOD(G{r}-F{r},1)+MOD(D{r}-C{r},1))*24,2)"
    assert ws[f"I{r}"].value == "Projekt A"
    for col in "CDFG":
        assert ws[f"{col}{r}"].number_format == "hh:mm"
    assert ws[f"H{r}"].number_format == "General"
    assert eval_h_formula(ws, f"H{r}") == 480
    assert cached_value(out, 0, f"H{r}") == pytest.approx(8.0)
    assert ws[f"E{r}"].number_format == "0" and ws[f"E{r}"].alignment.horizontal == "center"

    r20 = ex.day_row(20)
    assert ws[f"E{r20}"].value is None and ws[f"F{r20}"].value is None
    assert eval_h_formula(ws, f"H{r20}") == 330

    r27 = ex.day_row(27)
    assert ws[f"C{r27}"].value == "URLAUB"
    assert ws[f"H{r27}"].value is None  # Urlaub: keine Tagesarbeitszeit anzeigen

    filled_refs = {f"{c}{ex.day_row(d)}" for d in range(1, 32) for c in "B"}
    for d in (18, 20, 27):
        filled_refs |= {f"{c}{ex.day_row(d)}" for c in "CDEFGHI"}
    filled_refs |= {"G1", "I1"}
    assert_layout_equal(ws, tpl_ws, allow_alignment={f"E{r}"}, allow_numfmt=filled_refs, allow_value=filled_refs)
    assert raw_header_footer(out, "xl/worksheets/sheet1.xml") == raw_header_footer(TEMPLATE, "xl/worksheets/sheet1.xml")


def test_year_export_copies_layout(output_dir, tpl_ws):
    months = [full_month(2026, m, {}) for m in range(1, 13)]
    months[1]["days"][9] = work_day("2026-02-10", ("08:00", "12:00"), ("13:00", "17:00"))
    out = do_export("year_2026.xlsx", list(reversed(months)), output_dir)  # Reihenfolge egal -> sortiert
    wb = load_workbook(out)
    expected = [f"{n} 2026" for n in ex.MONTH_NAMES_DE]
    assert wb.sheetnames == expected
    for i, ws in enumerate(wb.worksheets):
        month = i + 1
        last = calendar.monthrange(2026, month)[1]
        refs = {f"B{ex.day_row(d)}" for d in range(1, last + 1)} | {"G1", "I1"}
        if month == 2:
            refs |= {f"{c}{ex.day_row(10)}" for c in "CDEFGH"}
        assert_layout_equal(ws, tpl_ws, allow_alignment={f"E{ex.day_row(10)}"} if month == 2 else set(),
                            allow_numfmt=refs, allow_value=refs)
        assert raw_header_footer(out, f"xl/worksheets/sheet{i + 1}.xml") == \
            raw_header_footer(TEMPLATE, "xl/worksheets/sheet1.xml")
        assert ws.sheet_view.tabSelected is (i == 0)
    # Februar: Zeilen für 29.–31. bleiben wie in der Vorlage
    feb = wb["Februar 2026"]
    for d in (29, 30, 31):
        r = ex.day_row(d)
        assert feb[f"A{r}"].value == d
        for col in "BCDEFGHI":
            assert feb[f"{col}{r}"].value is None


def test_midnight_and_break_modes(output_dir):
    filled = {
        # über Mitternacht
        "2026-04-01": work_day("2026-04-01", ("22:00", "02:00")),
        "2026-04-02": work_day("2026-04-02", ("20:00", "23:00"), ("23:30", "03:30")),
        # pauschale Pause 30 min
        "2026-04-03": work_day("2026-04-03", ("08:00", "16:30"), break_mode="duration", break_minutes=30),
        # explizite Pause innerhalb eines Intervalls
        "2026-04-06": work_day("2026-04-06", ("08:00", "17:00"), break_mode="intervals", breaks=[("12:00", "12:45")]),
        # mehr als zwei Intervalle
        "2026-04-07": work_day("2026-04-07", ("08:00", "10:00"), ("10:30", "12:00"), ("13:00", "17:00"), note="Kunde"),
        # zwei Intervalle + explizite Pause -> mehrere Pausenangaben
        "2026-04-08": work_day("2026-04-08", ("08:00", "12:00"), ("12:30", "17:00"), break_mode="intervals",
                               breaks=[("15:00", "15:15")]),
    }
    out = do_export("breaks_2026-04.xlsx", [full_month(2026, 4, filled)], output_dir)
    ws = load_workbook(out).active

    r = ex.day_row(1)
    assert (ws[f"C{r}"].value, ws[f"D{r}"].value) == (dt.time(22, 0), dt.time(2, 0))
    assert eval_h_formula(ws, f"H{r}") == 240
    assert cached_value(out, 0, f"H{r}") == pytest.approx(4.0)

    r = ex.day_row(2)
    assert ws[f"E{r}"].value == 30
    assert eval_h_formula(ws, f"H{r}") == 180 + 240

    r = ex.day_row(3)
    assert "-TIME(0,30,0)" in ws[f"H{r}"].value
    assert eval_h_formula(ws, f"H{r}") == 480
    assert ws[f"E{r}"].value == 30

    r = ex.day_row(6)
    assert ws[f"E{r}"].value == 45
    assert eval_h_formula(ws, f"H{r}") == 540 - 45

    r = ex.day_row(7)
    assert not str(ws[f"H{r}"].value).startswith("=")
    assert as_minutes(ws[f"H{r}"].value) == 120 + 90 + 240
    assert "weitere Arbeitszeit: 13:00–17:00" in ws[f"I{r}"].value
    assert "Kunde" in ws[f"I{r}"].value

    r = ex.day_row(8)
    assert ws[f"E{r}"].value == 45
    assert "Pausen: 12:00–12:30, 15:00–15:15" in ws[f"I{r}"].value
    assert eval_h_formula(ws, f"H{r}") == 240 + 270 - 15


def test_absences(output_dir):
    filled = {
        "2026-05-04": absence_day("2026-05-04", "vacation", 540),
        "2026-05-05": absence_day("2026-05-05", "sick", 480, note="Grippe"),
        "2026-05-06": absence_day("2026-05-06", "holiday", 480),
        "2026-05-07": absence_day("2026-05-07", "comp_time", 0),
        "2026-05-08": absence_day("2026-05-08", "other", 330, note="Behörde"),
        "2026-05-12": absence_day("2026-05-12", "doctor", 480),
        # halber Urlaubstag + Arbeit
        "2026-05-11": work_day("2026-05-11", ("08:00", "12:00"),
                               absence={"type": "vacation", "creditedMinutes": 240, "note": ""}),
    }
    days = full_month(2026, 5, filled)
    # gesetzlicher Feiertag ohne Eintrag
    days["days"][13] = empty_day("2026-05-14", holiday="Christi Himmelfahrt")
    out = do_export("absences_2026-05.xlsx", [days], output_dir)
    ws = load_workbook(out).active
    expect = {4: ("URLAUB", 540), 5: ("KRANK", 480), 6: ("FEIERTAG", 480), 7: ("ZA", 0), 8: ("ABWESEND", 330), 12: ("ARZT", 480)}
    for d, (text, minutes) in expect.items():
        r = ex.day_row(d)
        assert ws[f"C{r}"].value == text
        if text in ("URLAUB", "FEIERTAG"):
            assert ws[f"H{r}"].value is None  # keine Tagesarbeitszeit bei Urlaub/Feiertag
        else:
            assert as_minutes(ws[f"H{r}"].value) == minutes
        assert ws[f"D{r}"].value is None
    assert ws[f"I{ex.day_row(5)}"].value == "Grippe"
    assert ws[f"I{ex.day_row(8)}"].value == "Behörde"

    r = ex.day_row(11)
    assert ws[f"C{r}"].value == dt.time(8, 0)
    assert "+TIME(0,240,0)" in ws[f"H{r}"].value
    assert eval_h_formula(ws, f"H{r}") == 480
    assert ws[f"I{r}"].value.startswith("URLAUB 4:00")

    r = ex.day_row(14)
    assert ws[f"C{r}"].value == "FEIERTAG"
    assert ws[f"H{r}"].value is None
    assert ws[f"I{r}"].value == "Christi Himmelfahrt"


def test_range_export_only_fills_days_in_range(output_dir, tpl_ws):
    # Zeitraum 2026-01-20 bis 2026-02-05 -> Backend liefert nur diese Tage
    jan = {"year": 2026, "month": 1, "days": [empty_day(f"2026-01-{d:02d}") for d in range(20, 32)]}
    jan["days"][2] = work_day("2026-01-22", ("08:00", "12:00"))
    feb = {"year": 2026, "month": 2, "days": [empty_day(f"2026-02-{d:02d}") for d in range(1, 6)]}
    out = do_export("range.xlsx", [jan, feb], output_dir)
    wb = load_workbook(out)
    assert wb.sheetnames == ["Jänner 2026", "Februar 2026"]
    j = wb["Jänner 2026"]
    assert j[f"B{ex.day_row(19)}"].value is None
    assert j[f"B{ex.day_row(20)}"].value == "Di"
    assert j[f"C{ex.day_row(22)}"].value == dt.time(8, 0)
    f = wb["Februar 2026"]
    assert f[f"B{ex.day_row(5)}"].value == "Do"
    assert f[f"B{ex.day_row(6)}"].value is None


def test_no_employee_name_keeps_cell_empty(output_dir):
    out = do_export("noname.xlsx", [full_month(2026, 6, {})], output_dir, employee="")
    ws = load_workbook(out).active
    assert ws["G1"].value is None
    assert ws["I1"].value == "Monat: Juni 2026"


def test_template_cannot_be_overwritten(tmp_path):
    with pytest.raises(ExcelError):
        ex.export_workbook({"templatePath": str(TEMPLATE), "outputPath": str(TEMPLATE),
                            "months": [full_month(2026, 1, {})]})


@pytest.mark.parametrize("bad", [
    {}, {"templatePath": "x", "outputPath": "y", "months": []},
    {"templatePath": "x", "outputPath": "y", "months": [{"year": 2026, "month": 13, "days": []}]},
    {"templatePath": "x", "outputPath": "y", "months": [{"year": 2026, "month": 1}, {"year": 2026, "month": 1}]},
])
def test_invalid_input_rejected(bad):
    with pytest.raises(ExcelError):
        ex.validate_input(bad)


def test_day_outside_month_rejected(output_dir):
    with pytest.raises(ExcelError):
        do_export("bad.xlsx", [{"year": 2026, "month": 1, "days": [empty_day("2026-02-01")]}], output_dir)


def test_xml_wellformed_and_zip_valid(output_dir):
    out = do_export("xmlcheck.xlsx", [full_month(2026, m, {}) for m in (1, 2, 3)], output_dir)
    with zipfile.ZipFile(out) as z:
        assert z.testzip() is None
        names = z.namelist()
        assert "[Content_Types].xml" in names and "xl/workbook.xml" in names
        for n in names:
            if n.endswith(".xml") or n.endswith(".rels"):
                xml.dom.minidom.parseString(z.read(n))


def test_cli_export_end_to_end(output_dir):
    out = output_dir / "cli_export.xlsx"
    if out.exists():
        out.unlink()
    payload = {"templatePath": str(TEMPLATE), "outputPath": str(out), "employeeName": "Jörg Ähnlich",
               "months": [full_month(2026, 3, {"2026-03-18": work_day("2026-03-18", ("08:00", "12:00"))})]}
    res = run_cli(["export"], dumps(payload))
    assert res.returncode == 0, res.stderr.decode("utf-8", "replace")
    assert out.exists()
    assert load_workbook(out).active["G1"].value == "Jörg Ähnlich"

    bad = run_cli(["export"], b"{kein json")
    assert bad.returncode == 2
    assert b"EXCEL_ERROR" in bad.stderr


@pytest.mark.skipif(soffice_path() is None, reason="LibreOffice nicht installiert")
def test_libreoffice_can_open(output_dir, tmp_path):
    out = do_export("lo_check.xlsx", [
        full_month(2026, 3, {"2026-03-18": work_day("2026-03-18", ("08:00", "12:00"), ("12:30", "16:30")),
                             "2026-03-19": work_day("2026-03-19", ("22:00", "02:00"))}),
        full_month(2026, 4, {}),
    ], output_dir)
    profile = (tmp_path / "lo_profile").as_uri()
    res = subprocess.run(
        [soffice_path(), f"-env:UserInstallation={profile}", "--headless", "--norestore",
         "--convert-to", 'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true', "--outdir", str(tmp_path), str(out)],
        capture_output=True, timeout=180,
    )
    csv_file = tmp_path / "lo_check.csv"
    assert res.returncode == 0 and csv_file.exists(), res.stderr
    lines = csv_file.read_text(encoding="latin-1").splitlines()
    row18 = lines[ex.day_row(18) - 1].split(",")
    row19 = lines[ex.day_row(19) - 1].split(",")
    assert row18[2] == "08:00" and row18[7] == "8"
    assert row19[2] == "22:00" and row19[7] == "4"


@pytest.mark.skipif(soffice_path() is None, reason="LibreOffice nicht installiert")
def test_libreoffice_one_page_per_month(output_dir, tmp_path):
    """Lange Notizen/Monatsnamen dürfen keine zusätzliche (leere) Druckseite erzeugen."""
    long_note = "Sehr lange Bemerkung mit vielen Details zum Projekt und zum Kunden " * 3
    out = do_export("lo_pages.xlsx", [
        full_month(2026, 9, {"2026-09-01": work_day("2026-09-01", ("08:00", "10:00"), ("10:30", "12:00"),
                                                    ("13:00", "17:00"), note=long_note)}),
        full_month(2026, 12, {}),
    ], output_dir, employee="Maximilian Mustermann-Beispielname")
    profile = (tmp_path / "lo_profile").as_uri()
    res = subprocess.run(
        [soffice_path(), f"-env:UserInstallation={profile}", "--headless", "--norestore",
         "--convert-to", "pdf", "--outdir", str(tmp_path), str(out)],
        capture_output=True, timeout=180,
    )
    pdf = tmp_path / "lo_pages.pdf"
    assert res.returncode == 0 and pdf.exists(), res.stderr
    pages = len(re.findall(rb"/Type\s*/Page[^s]", pdf.read_bytes()))
    assert pages == 2
