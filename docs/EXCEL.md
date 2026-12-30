# Excel-Modul: Export & Import

Eigentümer: Excel-Agent. Code: `excel/azb_excel/` (Python 3 + openpyxl), Node-Brücke `app/src/server/excel/`,
Router `app/src/server/routes/export.ts` und `app/src/server/routes/import.ts`.

## 1. Analyse der Dateien

### 1.1 Vorlage `Arbeitszeitaufzeichung_Vorlage.xlsx`
(Original im Projektwurzelverzeichnis mit Tippfehler `Arbeitszeitaufzeichung_…`; der Export liest nur die Kopie
`excel/templates/Arbeitszeitaufzeichnung_Vorlage.xlsx` – beide sind byte-identisch, Tests prüfen per SHA-256, dass sie
unverändert bleiben.)

| Eigenschaft | Wert |
|---|---|
| Erzeuger | LibreOffice Calc (`fileVersion appName="Calc"`) |
| Blätter | genau eines: `Tabelle1`, belegter Bereich `A1:I39` |
| Definierte Namen / Druckbereich / Drucktitel | keine |
| Verbundene Zellen, bedingte Formatierung, Datenvalidierung, Formeln | keine |
| Seite | A4 (`paperSize=9`), Hochformat, `scale=100`, `fitToWidth=1`, `fitToHeight=1`, aber `fitToPage=false` (also 100 %) |
| Ränder (Zoll) | links/rechts 0,7875 · oben 0,8861 · unten 1,0528 · Kopf/Fuß 0,7875 |
| Kopfzeile | leer |
| Fußzeile | Mitte: `&"Times New Roman,Standard"&12&D &F` (Datum + Dateiname, Times 12) |
| Spaltenbreiten | A 4,73 · B 5,28 · C–H je 8,17 · I 22,81 (alle `customWidth`) |
| Zeilenhöhen | 1: 17 · 2: 35,05 · 3–33: 17 (custom) · 34–39: 12,8 (Standard) |
| Schrift | durchgehend Arial 10; A1, F1, I1 fett |
| Zahlenformate | alle „General“ |
| Ansicht | auf Zeile 16 gescrollt, aktive Zelle L4 |

Zellinhalte:

| Zelle(n) | Inhalt | Format/Rahmen |
|---|---|---|
| A1 | „ Arbeitszeitaufzeichung“ (Tippfehler im Original, bleibt) | fett, links/mittig, Rahmen links/oben/unten |
| B1–E1, G1, H1 | leer | Rahmen oben/unten (Titelleiste A1:I1 als ein Kasten) |
| F1 | „DN:“ | fett |
| I1 | „Monat:“ | fett, Rahmen rechts/oben/unten |
| A2–I2 | Tag · WT · Arbeits-beginn · Arbeits-ende · Pause von – bis · Arbeits-beginn · Arbeits-ende · Tagesar-beitszeit · Notizen | zentriert, C2–H2 mit Zeilenumbruch, alle Rahmen |
| A3–A33 | 1 … 31 (vorbefüllt) | zentriert, alle Rahmen |
| B3–I33 | leer | „general/unten“, alle Rahmen |
| A34, A35 | Erklärungstext (mit Tippfehlern, bleibt) | Kasten A34:I39 |
| A37 / G37 | „ Abgegeben am:“ / „Unterschrit Dienstnehmer:“ | |
| A39 | „ reguläre Arbeitszeit: Mo 8-12 + 13-18, Di-Do 8-12 + 13-17, Fr 8-12 + 12:30-14 = 38,5 Std/Wo“ | |

Die Vorlage hat **keine Stelle für eine Monatssumme** (Zeile 34 beginnt direkt mit dem Erklärungstext) – der Export
ergänzt daher keine Summe.

### 1.2 Alt-Dateien `Arbeitszeiten_2025.xlsx`, `Arbeitszeiten_2026.xlsx`
* Blätter: `Statistik`, 13 Monatsblätter, `Config`. Ein „Jahr“ läuft **März bis März**:
  2025er-Datei = `März2025` … `März2026`, 2026er-Datei = `März2026` … `März2027`.
  ⇒ **`März2026` ist in beiden Dateien** (in der 2025er-Datei ohne Daten, in der 2026er mit Daten ab 18.03.).
* Monatsblatt-Namen ohne Leerzeichen: `Jänner2026`, `Februar2026`, `März2026`, …
* Aufbau eines Monatsblatts (anders als die Vorlage!): Zeile 1 = Kopf
  (`Tag, Wochentag, Beginn, Ende, Pause, Beginn, Ende, Arbeitszeit, Notizen`), **Zeile 2 = Tag 1** … Zeile 32 = Tag 31.
  * A Tag (Zahl), B Wochentag ausgeschrieben („Montag“)
  * C/D Block 1, F/G Block 2 als `datetime.time` (Formate `hh:mm:ss` bzw. `[$-F400]h:mm:ss AM/PM`)
  * E `=F-D` (Pause als Dauer; Ausreißer: `=D13-D13`, einmal Konstante 1:00)
  * H `=(G-F)+(D-C)` (einmal `=(G9-F9)`); bei Abwesenheit **Konstante** = gutgeschriebene Zeit
  * I Notiz (Text, z. B. Orts-/Projektangabe) **oder** am Freitag/Wochenende Wochensumme `=SUM(H…)` (teils mit
    Vormonatsbezug), J Wochendifferenz `=I-Statistik!$F$…`
  * Abwesenheit: C = `URLAUB`, `Feiertag`, `FEIERTAG`; **geplanter Urlaub steht in Spalte D** (`D="URLAUB"`,
    C leer) – die Statistik zählt D als „Geplant“.
  * Zukünftige Tage sind teils mit `C = 08:00` ohne Ende vorbelegt (Dez. 2026 – März 2027).
* Formelzellen haben zwischengespeicherte Werte (werden beim Import mit `data_only=True` gelesen).
* `Statistik` (Urlaubszählung, Überstunden, Ausbezahlt, „FREI“-Tage 24./31.12.) und `Config` (Blattliste) werden
  beim Import **ignoriert**.

## 2. Export

### 2.1 Ablauf
1. Backend (`GET /api/export`) lädt Einträge (`listDayRecords`) und Einstellungen (`getUserSettings`), berechnet
   mit `buildDaySummaries` (`@azb/shared`) und gruppiert pro Monat (`summariesToMonths`, `app/src/server/excel/mapping.ts`).
2. `generateExport()` (`app/src/server/excel/bridge.ts`) startet `PYTHON_BIN excel/azb_excel/cli.py export`
   (ohne Shell, cwd `excel/`, Timeout 60 s), JSON per stdin, Ausgabe in `os.tmpdir()/azb-excel-XXXX/export.xlsx`;
   Datei wird gelesen, das Temp-Verzeichnis danach gelöscht. stderr geht nie an den Client.
3. Python lädt die Vorlage, **befüllt** sie (nicht nachgebaut) und speichert. Danach Nachbearbeitung des XML:
   * Kopf-/Fußzeile wird **byte-genau aus der Vorlage** übernommen (openpyxl würde `&12&D` zu `&12 &D` ändern).
   * Formelzellen in H erhalten das Ergebnis als zwischengespeicherten Wert (`<v>`), damit auch Viewer ohne
     Neuberechnung richtige Werte zeigen (zusätzlich `fullCalcOnLoad=1`).

Modi und Dateinamen: `month` → `Arbeitszeitaufzeichnung_2026-03.xlsx`, `year` → `…_2026.xlsx`,
`range` → `…_2026-01-01_bis_2026-03-31.xlsx` (max. 240 Monate), `all` → `…_gesamt.xlsx`
(Monatsanfang des ersten bis Monatsende des letzten Eintrags; ohne Einträge 404).
Audit: `audit(req, 'export', undefined, { mode, sheets })` – **keine Datumswerte**.

### 2.2 Blätter
* Ein Blatt pro Monat, Name `Jänner 2026`, `Februar 2026`, … (chronologisch, erstes Blatt aktiv).
* Erstes Blatt = das umbenannte Vorlagenblatt; weitere Blätter werden **vor dem Befüllen** aus dem unveränderten
  Vorlagenblatt kopiert. `copy_worksheet` überträgt Zellen/Stile, Zeilen-/Spaltenmaße, Ränder, `page_setup`,
  `print_options`, `sheet_properties`; **explizit nachgezogen** werden Kopf-/Fußzeilen, `pageSetUpPr`, Ansicht
  (Zoom, Gitternetz), Drucktitel, Schutz, bedingte Formatierung, Datenvalidierung, Seitenumbrüche, `sheet_format`.
  Tests vergleichen jedes Blatt eines Jahresexports mit der Vorlage.
* Ansicht wird auf A1 zurückgesetzt (Vorlage war auf Zeile 16 gescrollt) – reine Bildschirmansicht.
* **Druckbereich** wird auf `A1:I39` (= belegter Bereich der Vorlage) gesetzt. Begründung: ohne Druckbereich
  erzeugt LibreOffice bei langen Notizen eine leere zweite Seite; so entspricht der Ausdruck exakt der Vorlage
  (1 Seite pro Monat, per LibreOffice-Test geprüft).
* Bei Zeitraum-Export werden nur die Tage im Zeitraum befüllt (Backend liefert nur diese Tage); Zeilen für Tage,
  die es im Monat nicht gibt (z. B. 29.–31.02.), bleiben wie in der Vorlage (A behält 29/30/31).

### 2.3 Zellzuordnung (Zeile r = Tag + 2, also Tag 1 = Zeile 3 … Tag 31 = Zeile 33)

| Zelle | Inhalt | Format |
|---|---|---|
| G1 | `employeeName` (rechts neben „DN:“; läuft bei Bedarf in das leere H1) – leer, wenn kein Name | Vorlage |
| I1 | `Monat: Jänner 2026` (Beschriftung „Monat:“ bleibt als Präfix im selben Stil) | + „an Zellgröße anpassen“ |
| B r | Wochentag-Kürzel `Mo` … `So` (für jeden gelieferten Tag) | Vorlage |
| C r / D r | Intervall 1 Beginn/Ende (Excel-Uhrzeit) | `hh:mm` |
| E r | Gesamte Pausenzeit in **Minuten** als Zahl (z. B. `30`): Lücken zwischen den Intervallen + explizite/pauschale Pausen; Zeiten bei mehreren Pausen in Spalte I | zentriert, Format `0` |
| F r / G r | Intervall 2 Beginn/Ende | `hh:mm` |
| H r | Tagesarbeitszeit in **Dezimalstunden** (z. B. `8`, `5,5`, `8,75`), Formel `=ROUND((MOD(Gr-Fr,1)+MOD(Dr-Cr,1))*24,2)` (MOD für Mitternacht); bei **Urlaub und Feiertag bleibt H leer** (Import: Gutschrift = Sollzeit) | `Standard` |
| I r | Notizen (Tagesnotiz, Abwesenheitsnotiz, Zusatzinfos, durch „; “ getrennt) | + „an Zellgröße anpassen“ |

Abwesenheit ohne Arbeitszeit: C = `URLAUB` (vacation), `KRANK` (sick), `ARZT` (doctor), `FEIERTAG` (holiday), `ZA` (comp_time),
`ABWESEND` (other); H = Gutschrift (`calc.creditedMinutes`) als Wert `[h]:mm`, I = Abwesenheitsnotiz.
Gesetzlicher Feiertag **ohne Eintrag**: C = `FEIERTAG`, I = Name des Feiertags, H leer (wie in den Alt-Dateien).

Schriften, Rahmen, Füllungen, Schutz bleiben in allen Zellen unverändert; geändert werden nur Werte, in befüllten
Zeit-/Dauerzellen das Zahlenformat und in E/I/I1 die Ausrichtungsoption „an Zellgröße anpassen“ (Spalten sind für
„hh:mm–hh:mm“ bzw. lange Notizen zu schmal; ohne Option würde Text abgeschnitten bzw. über den Rand ragen).

### 2.4 Sonderfälle (H stimmt immer mit `@azb/shared` überein)
Python rechnet nicht selbst; es erzeugt die Formel, wertet sie nach und schreibt sie nur, wenn das Ergebnis
`actualMinutes` aus dem Backend entspricht – sonst den Wert.
* **Über Mitternacht**: Ende < Beginn, `MOD(...,1)` liefert die richtige Dauer (22:00–02:00 = 4:00).
* **Pausenmodus `duration`** (pauschal): Formel `… -TIME(0,30,0)`; E = Dauer `0:30`.
* **Pausenmodus `intervals`** (explizit): Formel `… -TIME(0,<Pausenminuten>,0)`; E = erste Pause „von–bis“.
  Mehrere Pausenangaben (Lücke + explizite Pausen) → E = erste, I enthält `Pausen: a, b, …`.
* **Mehr als 2 Intervalle**: C/D = Intervall 1, F/G = Intervall 2, H = **Wert** (Summe aller Intervalle netto),
  I enthält `weitere Arbeitszeit: 13:00–17:00, …`.
* **Abwesenheit + Arbeitszeit** (z. B. halber Urlaubstag): Zeiten in C–G, H = Formel `… +TIME(0,<Gutschrift>,0)`,
  I beginnt mit `URLAUB 4:00`.
* Grenzfälle, die TIME() nicht abbilden kann (≥ 24 h), werden automatisch als Wert geschrieben.

### 2.5 Export-Eingabe (stdin-JSON)
```jsonc
{
  "templatePath": "…/excel/templates/Arbeitszeitaufzeichnung_Vorlage.xlsx",
  "outputPath": "…/tmp/azb-excel-XXXX/export.xlsx",   // darf nicht die Vorlage sein
  "employeeName": "Max Muster",
  "months": [                                           // 1..240, jeder (year, month) nur einmal
    { "year": 2026, "month": 3, "days": [
      { "date": "2026-03-18", "hasRecord": true,
        "intervals": [{"start": "08:00", "end": "12:00"}, {"start": "12:30", "end": "16:30"}],
        "breakMode": "none", "breaks": [], "breakMinutes": 0,
        "netMinutes": 480, "actualMinutes": 480,          // aus computeDay (@azb/shared)
        "absence": null,                                   // oder {type, creditedMinutes (berechnet), note}
        "note": "", "holidayName": null },
      { "date": "2026-03-19", "hasRecord": false, "holidayName": null }
    ] }
  ]
}
```
Ausgabe stdout: `{"ok": true, "sheets": [...], "outputPath": "..."}`. Exit-Codes: 0 ok, 2 fachlicher Fehler
(`EXCEL_ERROR: <deutsche Meldung ohne Daten>` auf stderr), 1 intern (nur Fehlertyp), 64 falscher Aufruf.
TypeScript-Typen: `ExcelExportInput`/`ExcelExportMonth`/`ExcelExportDay` in `app/src/server/excel/bridge.ts`.

## 3. Import

`POST /api/import/preview` (multer memoryStorage, Feld `file`, nur `.xlsx`, max. 5 MB, Magic Bytes `PK`) →
`parseImport()` → `python cli.py import <tempdatei>` → `{days, warnings}`; das Backend prüft jeden Tag zusätzlich mit
`validateDayInput` (ungültige → Warnung, nicht übernommen) und setzt `exists` über `listDayRecords`.
`POST /api/import/commit` `{days, overwrite}` → chronologisch `upsertDay`; vorhandene Tage ohne `overwrite` werden
übersprungen; Fehler einzelner Tage (z. B. 409 Überschneidung) landen in `errors` (`TT.MM.JJJJ: Meldung`).
Max. 3000 Tage pro Commit (globales JSON-Limit 1 MB). Audit `import.preview` / `import.commit` nur mit Zählern.

### 3.1 Regeln
* **Monatsblätter** werden am Namen erkannt: Monatsname (Jänner/Januar/Jaenner, Feber, März/Maerz, …) + Jahr,
  mit oder ohne Leerzeichen (`Jänner2026`, `März 2026`). Alle anderen Blätter (Statistik, Config) werden ignoriert.
* **Layout-Erkennung**: A1 = „Tag“ → Alt-Datei (Tag 1 in Zeile 2); A1 „Arbeitszeitaufzeichung“ + A2 = „Tag“ →
  eigener Export/Vorlage (Tag 1 in Zeile 3). So lassen sich auch eigene Exporte wieder importieren.
* **Zeiten** (C, D, F, G): `datetime.time`/`datetime`, Zahl (Tagesbruchteil, 1.0 = 24:00), `timedelta`, Text
  `8:00`, `08.30`, `17:45:00`; Formeln über den zwischengespeicherten Wert. Sekunden werden auf Minuten gerundet.
* **Intervalle**: (C,D) und (F,G), sofern beide gesetzt und verschieden. `breakMode = 'none'` (Pausen = Lücken,
  wie bisher). Ende < Beginn = über Mitternacht.
* **Halbe Einträge** (nur Beginn oder nur Ende, Beginn = Ende): Zeitpaar wird übersprungen, gesammelte Warnung pro
  Blatt. Bleibt am Tag nichts übrig, wird der Tag nicht importiert (betrifft v. a. vorbelegte Zukunftstage `08:00`).
* **Abwesenheit**: Text in C (oder D = geplant) → `URLAUB`→vacation, `FEIERTAG`/`Feiertag`→holiday,
  `KRANK`/`KRANKENSTAND`→sick, `ARZT`/`ARZTBESUCH`→doctor, `ZA`/`ZEITAUSGLEICH`→comp_time, sonstiger Text→other (Text als Abwesenheitsnotiz).
  `creditedMinutes` = Wert aus H; **Ausnahme Feiertag → `null`** (siehe 4.). Text in Spalte D (geplanter Urlaub)
  wird als Urlaub übernommen, mit Warnung.
* **Notizen** aus I nur, wenn Text und keine Formel (Wochensummen `=SUM(...)` werden ignoriert). E, J und
  weitere Spalten werden ignoriert; H wird bei Arbeitstagen nur zur Plausibilitätsprüfung verwendet
  (Abweichung > 1 min → Warnung).
* **Plausibilität**: Tag in A ≠ erwarteter Tag → Warnung; Wochentag in B passt nicht zum Datum → Warnung;
  Inhalte in Zeilen für nicht existierende Tage (30.02.) → ignoriert, Warnung.
* **Doppelte Monate** (CLI mit mehreren Dateien, z. B. `März2026` in beiden Alt-Dateien): Warnung, Tage werden
  zusammengeführt; identische Einträge still, unterschiedliche → Eintrag aus der **später angegebenen** Datei
  gewinnt (Warnung mit Datum). Über die API (eine Datei pro Upload) greift stattdessen `exists`/`overwrite`.
* **Sicherheit**: ZIP-Prüfung vor dem Laden (max. 2000 Einträge, 200 MB entpackt), `defusedxml` (falls
  installiert) härtet den XML-Parser, keine Makros/Formeln werden ausgeführt.

Ergebnis mit den echten Dateien: 464 Tage (18.03.2025 – 01.01.2027), 7 Warnungen (unvollständige
Zukunftstage Dez. 2026 – März 2027, geplanter Urlaub, März 2026 doppelt). Stichprobe 18.03.2026 =
08:00–12:00 + 12:30–16:30.

### 3.2 Ausgabeformat
```jsonc
{ "days": [ { "date": "2026-03-18", "input": {
    "intervals": [{"start":"08:00","end":"12:00"},{"start":"12:30","end":"16:30"}],
    "breakMode": "none", "breaks": [], "breakMinutes": 0, "note": "",
    "absence": null } } ],              // absence: {type, creditedMinutes: number|null, note}
  "warnings": ["Blatt „Dezember2026“: …"] }
```

## 4. Offene / nicht eindeutig zuordenbare Punkte (gewählte Lösung)

| Punkt | Entscheidung | Begründung |
|---|---|---|
| Monat neben „Monat:“ | I1 = „Monat: Jänner 2026“ | I ist die letzte Spalte der Titelleiste; J liegt außerhalb des Rahmens/Druckbereichs. Beschriftung bleibt erhalten. |
| Mitarbeitername | G1 (läuft in leeres H1) | direkt rechts neben „DN:“ (F1), innerhalb der Titelleiste |
| Spalte E „Pause von – bis“ | Text „hh:mm–hh:mm“ statt Dauer | Kopfzeile der Vorlage verlangt von–bis; Alt-Dateien nutzten zwar `=F-D`, das ist aber aus D/F ablesbar. Pauschale Pausen werden als Dauer `0:30` angezeigt. |
| H-Formel | `MOD(G-F,1)+MOD(D-C,1)` statt `(G-F)+(D-C)` | korrekt über Mitternacht, sonst identisch zur Alt-Logik |
| Monatssumme | keine | Vorlage hat keine Zelle dafür; keine Layoutänderung |
| Druckbereich | auf A1:I39 gesetzt | verhindert leere Zusatzseiten bei langen Notizen; Druckbild = Vorlage |
| „An Zellgröße anpassen“ in E/I/I1 | gesetzt | Inhalte passen sonst nicht in die schmalen Spalten |
| Zeilen 34–39 | Höhe 12,8 bleibt, wird aber als `customHeight` gespeichert (openpyxl) | optisch identisch |
| Feiertag-Gutschrift beim Import | `creditedMinutes = null` (= Sollzeit des Tages) | bei `autoPublicHolidays` ist das Soll an gesetzlichen Feiertagen 0; die alte Gutschrift (z. B. 8:00) würde sonst als Überstunden zählen |
| Urlaub an gesetzlichem Feiertag (z. B. 01.01.2027 als „geplanter Urlaub“ 5:30) | wird unverändert als Urlaub mit Gutschrift übernommen | Python kennt keine Feiertage (Logik liegt in `@azb/shared`); Benutzer sieht es in der Vorschau |
| Wochensummen/-differenzen (I/J), Statistik („Ausbezahlt“, Übertrag „Startpunkt von letztem Jahr“) | nicht importiert | sind abgeleitete Werte; Startsaldo ggf. manuell in den Einstellungen (`balanceStartMinutes`) erfassen |
| Statistik „FREI“ (24./31.12.) | ignoriert | die Tage sind in den Monatsblättern bereits als URLAUB erfasst |
| Re-Import eigener Exporte | unterstützt (best effort) | Zusatzinfos in I (z. B. „weitere Arbeitszeit“) kommen als Notiz zurück |

## 5. Tests & Ausführung
* `python3 -m pytest excel/tests -q` (bzw. `npm run test:excel`) – 67 Tests: Export gegen die echte Vorlage
  (Werte, Formeln + nachgerechnete Ergebnisse, Stile/Fonts/Rahmen/Ausrichtung, Spaltenbreiten, Zeilenhöhen,
  Druckeinstellungen, Ränder, Kopf/Fuß roh-XML-identisch, Blattreihenfolge, Vorlage per Hash unverändert),
  Mehrmonats-/Zeitraum-Export, Mitternacht, Pausenmodi, Abwesenheiten, Import beider Alt-Dateien, synthetische
  Sonderfälle, Rundreise Export→Import, CLI. Mit LibreOffice (falls installiert): CSV-Konvertierung prüft
  berechnete Werte, PDF-Konvertierung prüft 1 Seite pro Monat. Ausgaben in einem temporären
  Verzeichnis je Lauf (`pytest --basetemp=<ordner>`, um sie anzusehen).
* `npx vitest run tests/excel-bridge.test.ts` (im `app/`) – Brücke, Mapping, Router mit gemockten Services
  (keine DB nötig).
* Python-Abhängigkeiten: `excel/requirements.txt` (openpyxl, empfohlen defusedxml, pytest).
* Manuell: `cd excel && python3 -m azb_excel.export < eingabe.json`,
  `python excel/azb_excel/cli.py import Arbeitszeiten_2026.xlsx`.

## Eigene Vorlagen (`custom.py`, `sheets.py`)

* **Beispielwerte** in den zugeordneten Spalten werden vor dem Befüllen entfernt; Formate und Formeln bleiben.
* **Tabellenende:** Eine Summe über die Tageszeilen in einer zugeordneten Spalte oder eine Beschriftung ohne Ziffern
  in einer Datums-/Stundenspalte gilt als Ende der Tabelle und wird nie überschrieben. Reicht der Platz nicht, bricht
  der Export mit einer Meldung ab. Ohne erkanntes Ende wird die Liste mit Format und Zeilenformeln der ersten
  Datenzeile verlängert (auch der Bereich einer Excel-Tabelle).
* **Blattnamen:** Bezüge in Formeln, Namen, bedingten Formaten und Diagrammen folgen der Umbenennung. Übersichtsblätter
  zeigen bei mehreren Monaten auf den ersten Monat.
* **Bilder, Diagramme und Excel-Tabellen** werden in jedes Monatsblatt kopiert. Bilder brauchen Pillow.
* **Grenzen:** openpyxl liest Diagramme nicht vollständig, einzelne Gestaltungsdetails können fehlen. Formen, Textfelder
  und WMF/EMF-Bilder gehen verloren. Bedingte Formate werden beim Verlängern einer Liste nicht erweitert.
