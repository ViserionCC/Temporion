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


# --- Vorlagen aus der Praxis: Beispieldaten, Summe, Übersicht, Logo, Diagramm, Tabelle ---

COLS = {"date": "A", "start1": "B", "end1": "C", "actualHours": "D", "note": "E"}


@pytest.fixture
def rich(tmp_path):
    from openpyxl.chart import BarChart, Reference
    from openpyxl.drawing.image import Image
    from openpyxl.styles import Border, Side
    from openpyxl.workbook.defined_name import DefinedName
    from PIL import Image as PilImage

    png = tmp_path / "logo.png"
    PilImage.new("RGB", (40, 20), "red").save(png)
    wb = Workbook()
    ws = wb.active
    ws.title = "Vorlage"
    for r in range(5, 36):
        ws[f"B{r}"].border = Border(left=Side(style="thin"))
    ws["B6"], ws["E6"], ws["C7"] = "06:00", "Beispielnotiz", "URLAUB"
    ws["D36"] = "=SUM(D5:D35)"
    ws["F36"] = '=Vorlage!D36&"Vorlage!"'
    ws.add_image(Image(str(png)), "H1")
    chart = BarChart()
    chart.add_data(Reference(ws, min_col=4, min_row=5, max_row=35))
    ws.add_chart(chart, "H8")
    wb.create_sheet("Übersicht")["A1"] = "=Vorlage!D36"
    wb.defined_names["Summe"] = DefinedName("Summe", attr_text="Vorlage!$D$36")
    p = tmp_path / "rich.xlsx"
    wb.save(p)
    return str(p)


def month(m, days=28, skip=(2, 3)):
    return {"year": 2026, "month": m, "days": [
        day(f"2026-{m:02}-{n:02}", **({"hasRecord": False, "intervals": []} if n in skip else {})) for n in range(1, days + 1)]}


def test_sample_values_are_removed(rich, tmp_path):
    wb = run(rich, tmp_path, mapping(columns=COLS, headerCells=[]), [month(2), month(3)])
    for name in ("Februar 2026", "März 2026"):
        assert [wb[name][c].value for c in ("B6", "E6", "C7")] == [None, None, None]
        assert wb[name]["B6"].border.left.style == "thin"
        assert wb[name]["D36"].value == "=SUM(D5:D35)"


def test_references_follow_renamed_sheet(rich, tmp_path):
    wb = run(rich, tmp_path, mapping(columns=COLS, headerCells=[]), [month(2), month(3)])
    assert wb["Übersicht"]["A1"].value == "='Februar 2026'!D36"
    assert wb.defined_names["Summe"].attr_text == "'Februar 2026'!$D$36"
    # Text in Formeln bleibt unverändert, die Kopie verweist auf sich selbst
    assert wb["Februar 2026"]["F36"].value == "='Februar 2026'!D36&\"Vorlage!\""
    assert wb["März 2026"]["F36"].value == "='März 2026'!D36&\"Vorlage!\""


def test_images_and_charts_on_every_month(rich, tmp_path):
    wb = run(rich, tmp_path, mapping(columns=COLS, headerCells=[]), [month(2), month(3)])
    for name in ("Februar 2026", "März 2026"):
        assert len(wb[name]._images) == 1
        assert len(wb[name]._charts) == 1
        assert wb[name]._charts[0].ser[0].val.numRef.f == f"'{name}'!$D$5:$D$35"


def test_continuous_never_overwrites_total(rich, tmp_path):
    m = mapping("continuous", columns=COLS, headerCells=[])
    assert run(rich, tmp_path, m, [month(2)])["Vorlage"]["D36"].value == "=SUM(D5:D35)"
    with pytest.raises(ExcelError, match="Platz für 31 Tage"):
        run(rich, tmp_path, m, [month(2), month(3)])


def test_short_month_table_is_rejected(rich, tmp_path):
    with pytest.raises(ExcelError, match="würde überschrieben"):
        run(rich, tmp_path, mapping(columns=COLS, headerCells=[], firstRow=8), [month(3)])


def test_continuous_extends_format_formulas_and_table(tmp_path):
    from openpyxl.styles import Font
    from openpyxl.worksheet.table import Table

    wb = Workbook()
    ws = wb.active
    ws.title = "Vorlage"
    ws.append(["Datum", "Von", "Bis", "Std", "Notiz", "Prozent"])
    ws.append([None] * 5 + ["=D2/8"])
    ws["B2"].font = Font(bold=True)
    ws.add_table(Table(displayName="Zeiten", ref="A1:F2"))
    p = tmp_path / "list.xlsx"
    wb.save(p)
    out = run(str(p), tmp_path, mapping("continuous", columns=COLS, headerCells=[], firstRow=2), [month(2), month(3)])["Vorlage"]
    assert out["B57"].font.bold and out["F57"].value == "=D57/8"
    assert out.tables["Zeiten"].ref == "A1:F57"


def test_tables_are_copied_with_unique_names(tmp_path):
    from openpyxl.worksheet.table import Table

    wb = Workbook()
    ws = wb.active
    ws.title = "Vorlage"
    for i, h in enumerate(["Datum", "Von", "Bis", "Std", "Notiz"], 1):
        ws.cell(4, i, h)
    ws.add_table(Table(displayName="Zeiten", ref="A4:E35"))
    ws["G1"] = "=SUM(Zeiten[Std])"
    p = tmp_path / "tab.xlsx"
    wb.save(p)
    out = run(str(p), tmp_path, mapping(columns=COLS, headerCells=[]), [month(2), month(3)])
    (name,) = out["März 2026"].tables
    assert name != "Zeiten" and out["März 2026"]["G1"].value == f"=SUM({name}[Std])"
    assert out["Februar 2026"]["G1"].value == "=SUM(Zeiten[Std])"


def test_original_template_as_custom_template(tmp_path):
    from conftest import TEMPLATE

    cols = {"weekday": "B", "date": "A", "start1": "C", "end1": "D", "actualHours": "H", "note": "I"}
    out = run(str(TEMPLATE), tmp_path, mapping(sheetName="", columns=cols, headerCells=[], firstRow=3), [month(2), month(3, 31)])
    assert out["März 2026"]["A34"].value == load_workbook(TEMPLATE).worksheets[0]["A34"].value
