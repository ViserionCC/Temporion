"""Freie Vorlagen: Zuordnung, Textschutz, Layouts, Ablehnung gefährlicher Dateien."""
import json
import zipfile

import pytest
from openpyxl import Workbook, load_workbook

from azb_excel import custom
from azb_excel.common import ExcelError


def day(date, **kw):
    base = {"date": date, "hasRecord": True, "intervals": [{"start": "08:00", "end": "12:00"}, {"start": "12:30", "end": "16:30"}],
            "breakMinutes": 30, "netMinutes": 480, "actualMinutes": 480, "targetMinutes": 480, "diffMinutes": 0,
            "absence": None, "note": "", "holidayName": None}
    base.update(kw)
    return base


@pytest.fixture
def template(tmp_path):
    wb = Workbook()
    ws = wb.active
    ws.title = "Vorlage"
    ws["A1"] = "Name:"
    ws["B2"].number_format = "General"
    p = tmp_path / "t.xlsx"
    wb.save(p)
    return str(p)


def mapping(layout="sheetPerMonth", **kw):
    m = {"layout": layout, "sheetName": "Vorlage", "firstRow": 5,
         "columns": {"date": "A", "start1": "B", "end1": "C", "start2": "D", "end2": "E", "breakMinutes": "F",
                     "actualHours": "G", "note": "H", "absence": "I"},
         "headerCells": [{"cell": "B1", "kind": "employeeName"}, {"cell": "D1", "kind": "monthLabel"}]}
    m.update(kw)
    return m


def run(template, tmp_path, m, months, employee="Max"):
    out = tmp_path / "out.xlsx"
    custom.export_custom({"templatePath": template, "outputPath": str(out), "mapping": m,
                          "employeeName": employee, "months": months})
    return load_workbook(out)


def test_sheet_per_month(template, tmp_path):
    months = [{"year": 2026, "month": 3, "days": [day("2026-03-02")]}, {"year": 2026, "month": 4, "days": [day("2026-04-01")]}]
    wb = run(template, tmp_path, mapping(), months)
    assert wb.sheetnames == ["März 2026", "April 2026"]
    ws = wb["März 2026"]
    assert ws["B1"].value == "Max" and ws["D1"].value == "März 2026"
    assert ws["A6"].value.day == 2  # Zeile = Startzeile + Tag - 1
    assert ws["B6"].value.hour == 8 and ws["E6"].value.minute == 30
    assert ws["F6"].value == 30 and ws["G6"].value == 8
    assert wb["April 2026"]["A5"].value.day == 1


def test_continuous_and_skip_empty(template, tmp_path):
    m = mapping("continuous", includeEmptyDays=False)
    months = [{"year": 2026, "month": 3, "days": [day("2026-03-02"), day("2026-03-03", hasRecord=False, intervals=[]), day("2026-03-04")]}]
    ws = run(template, tmp_path, m, months).active
    assert ws["A5"].value.day == 2 and ws["A6"].value.day == 4 and ws["A7"].value is None


def test_text_never_becomes_formula(template, tmp_path):
    months = [{"year": 2026, "month": 3, "days": [day("2026-03-02", note='=HYPERLINK("http://x","y")')]}]
    ws = run(template, tmp_path, mapping(), months, employee="=1+1")["März 2026"]
    assert ws["H6"].data_type == "s" and ws["H6"].value.startswith("=HYPERLINK")
    assert ws["B1"].data_type == "s"


def test_vacation_and_holiday_have_no_hours(template, tmp_path):
    d = day("2026-03-02", intervals=[], netMinutes=0, actualMinutes=480, absence={"type": "vacation", "note": ""})
    ws = run(template, tmp_path, mapping(), [{"year": 2026, "month": 3, "days": [d]}])["März 2026"]
    assert ws["G6"].value is None and ws["I6"].value == "URLAUB"


@pytest.mark.parametrize("bad", [
    {"layout": "x"}, {"firstRow": 0}, {"columns": {"date": "1A"}}, {"columns": {"date": "A", "note": "A"}},
    {"headerCells": [{"cell": "B0", "kind": "employeeName"}]}, {"headerCells": [{"cell": "B1", "kind": "evil"}]},
])
def test_invalid_mapping_rejected(bad):
    with pytest.raises(ExcelError):
        custom.validate_mapping({**mapping(), **bad})


def test_merged_cell_gives_clear_error(template, tmp_path):
    wb = load_workbook(template)
    wb["Vorlage"].merge_cells("A1:C1")
    wb.save(template)
    m = mapping(headerCells=[{"cell": "B1", "kind": "employeeName"}])
    with pytest.raises(ExcelError, match="verbundenen"):
        run(template, tmp_path, m, [{"year": 2026, "month": 3, "days": []}])


def test_rejects_non_xlsx_and_macros(tmp_path):
    p = tmp_path / "x.xlsx"
    p.write_bytes(b"PK\x03\x04nonsense")
    with pytest.raises(ExcelError):
        custom.inspect(str(p), None)
    z = tmp_path / "m.xlsx"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("xl/workbook.xml", "<x/>")
        f.writestr("xl/vbaProject.bin", "x")
    with pytest.raises(ExcelError, match="Makros"):
        custom.inspect(str(z), None)


def test_inspect_grid(template):
    r = custom.inspect(template, None)
    assert r["sheets"] == ["Vorlage"] and r["grid"][0][0] == "Name:"
