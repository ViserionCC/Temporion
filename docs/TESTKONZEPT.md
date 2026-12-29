# Testkonzept – Arbeitszeiterfassung

Stand: 2026-12-14 · Verantwortlich: QA-Agent · Grundlage: `docs/ARCHITECTURE.md` (verbindlicher Vertrag)

## 1. Ziele

* Korrektheit der Arbeitszeitberechnung (identische Logik in Backend und Frontend über `@azb/shared`).
* Vertraulichkeit: Arbeitszeitdaten nur verschlüsselt in der DB, strikte Benutzertrennung, keine
  Admin-Einsicht in fremde Arbeitszeiten.
* Robustheit der Authentifizierung (Erstregistrierung atomar, CSRF, Sessions, Rate-Limit).
* Excel-Export in die Originalvorlage ohne Verlust von Formatierungen, Import der Alt-Dateien.
* Keine Regressionen: alle Suites laufen mit einem Befehl (`npm test` im Projektroot).

## 2. Testebenen

| # | Ebene | Werkzeug | Ort | Umgebung |
|---|---|---|---|---|
| 1 | Unit – Berechnung, Datum, Feiertage, Formatierung | Vitest | `shared/test/*.test.ts` | rein in-memory, keine Abhängigkeiten |
| 2 | Backend-Integration (HTTP über `createApp()`) | Vitest + supertest | `app/tests/*.test.ts` | **echte MariaDB**, Tabellenpräfix `test_` (erzwungen in `app/tests/setup-env.ts`), Migrationen über `runMigrations()` |
| 3 | Kryptografie (Envelope, AAD, Rotation, Shredding) | Vitest | `app/tests/crypto.test.ts`, `app/tests/security.test.ts` | Test-Master-Key aus `setup-env.ts`, DB mit `test_` |
| 4 | Berechtigungen / IDOR / Benutzertrennung | Vitest + supertest | `app/tests/isolation.test.ts`, `app/tests/e2e.smoke.test.ts` | wie 2 |
| 5 | LDAP/AD | Vitest + In-Process-LDAP-Server (`ldapjs` als devDependency, TLS mit selbstsigniertem Zertifikat) | `app/tests/ldap.test.ts` | kein externer Verzeichnisdienst nötig |
| 6 | Excel Export/Import | pytest + openpyxl | `excel/tests/test_*.py` | gegen die **echte Vorlage** `excel/templates/Arbeitszeitaufzeichnung_Vorlage.xlsx` und die Alt-Dateien `Arbeitszeiten_2025.xlsx`/`Arbeitszeiten_2026.xlsx` (nur lesend) |
| 7 | Frontend-Komponenten | Vitest + Testing Library + jsdom | `app/src/**/*.test.tsx` | API gemockt |
| 8 | End-to-End-Smoke | Vitest + supertest gegen `createApp()` | `app/tests/e2e.smoke.test.ts` | echte DB (`test_`), echter Python-Export, Prüfung der xlsx per Python/openpyxl |
| 9 | Statische Prüfungen | `tsc --noEmit`, Code-Suche | manuell, Ergebnis in `docs/QA-BERICHT.md` Abschnitt 4 | – |

### Grundregeln der Testumgebung

* Tests berühren **nur Tabellen mit Präfix `test_`** (`DB_TABLE_PREFIX=test_` wird in `setup-env.ts` gesetzt,
  bevor `config.ts` geladen wird). Vor einer Suite werden ausschließlich `test_%`-Tabellen gedroppt
  (`SHOW TABLES LIKE 'test\_%'`), danach `runMigrations()`.
* Backend-Testdateien laufen sequenziell (`fileParallelism: false`), da sie dieselbe DB teilen.
  Mehrere Backend-Testläufe auf derselben Datenbank warten aufeinander: `tests/global-setup.ts` hält je Lauf eine
  Sperre (`GET_LOCK`), weil jeder Lauf die `test_`-Tabellen neu anlegt.
* Kein Test startet einen dauerhaften Server – supertest spricht die Hono-App über einen In-Process-Node-Listener an.
* Die persönlichen Alt-Dateien `Arbeitszeiten_202x.xlsx` liegen nicht im Repository; Tests dagegen werden ohne sie
  übersprungen. Alle übrigen Importtests nutzen erzeugte Dateien.
* Die Excel-Originaldateien werden nur gelesen; Exporte entstehen im Temp-Verzeichnis.
* Testpasswörter sind generierte Werte im Testcode (keine echten Zugangsdaten), Master Key ist ein
  deterministischer Test-Key (`Buffer.alloc(32, 7)`), sofern nicht per `.env` gesetzt.

## 3. Ausführung

```bash
npm test -w shared                      # Ebene 1
cd app && npx vitest run --project server            # Ebenen 2–5, 8 (MariaDB muss laufen, .env im Projektroot)
cd app && npx vitest run --project ui           # Ebene 7
python3 -m pytest excel/tests -q         # Ebene 6 (aus Projektroot)
cd app && npx tsc --noEmit          # Ebene 9
npm run typecheck
npm test                                # alles
```

## 4. Testmatrix der Pflichtpunkte

Status: Stand 2026-12-14, alle aufgeführten Tests grün (Details und Befunde in `docs/QA-BERICHT.md`).

| Pflichtpunkt | Ebene | Datei → Testname(n) |
|---|---|---|
| Registrierung: erster Benutzer = Admin | 2, 8 | `app/tests/auth.test.ts` → „erster Benutzer ist Admin, Status meldet Setup abgeschlossen“; `app/tests/e2e.smoke.test.ts` → „1. erster Benutzer wird Admin“ |
| Registrierung: weitere Benutzer = User | 2, 8 | `auth.test.ts` → „Registrierung ist nach dem ersten Admin deaktiviert“, „zweiter Benutzer wird "user", wenn der Admin die Registrierung aktiviert“; e2e → „3. Registrierung nach Ersteinrichtung deaktiviert“, „4. Admin aktiviert Registrierung, zweiter Benutzer wird User“ |
| Parallele Erstregistrierung | 2 | `auth.test.ts` → „erzeugt bei 10 gleichzeitigen Registrierungen genau einen Admin“ |
| Ver-/Entschlüsselung | 3, 8 | `app/tests/crypto.test.ts` → „Roundtrip mit Format v1.<keyVersion>.<iv>.<ct\|\|tag>“, „jeder Datensatz erhält einen eigenen IV“, „erkennt Manipulation von IV, Ciphertext, Tag und AAD“, „Vertauschen von Chiffraten zwischen Datensätzen schlägt fehl (AAD-Bindung)“, „Benutzer B kann Envelope von A nicht entschlüsseln (andere DEK)“, „DEK-Rotation …“, „Master-Key-Rotation …“, „deleteUserKeys (Crypto-Shredding) …“; `days.test.ts` → „Rohdaten enthalten kein Datum, keine Uhrzeit, keine Notiz im Klartext“; e2e → „15. Datenbank enthält keine Klartext-Arbeitszeitdaten“ |
| Benutzertrennung | 4, 8 | `app/tests/isolation.test.ts` → „B sieht den Tag von A nicht“, „B ändert/löscht nur eigene Daten – A bleibt unverändert“, „Benutzer-IDs im Request werden ignoriert bzw. abgelehnt“, „Datensätze von A sind mit A verschlüsselt – B kann sie nicht lesen“; e2e → „8. Dashboard-Werte exakt“ (A sieht nichts von B), „13. IDOR-Versuche und Header-Manipulation“, „15a. Import-Commit … B bleibt unberührt“ |
| Berechtigungen | 2, 4, 7, 8 | `isolation.test.ts` → „Nicht-Admin bekommt 403 auf /api/admin/*“, „Admin bekommt keine fremden Arbeitszeitdaten“, „letzter aktiver Admin kann nicht herabgestuft werden …“; `auth.test.ts` → „deaktivierter Benutzer kann sich nicht anmelden …“, „CSRF-Token fehlt ⇒ 403 CSRF_INVALID“; `app/tests/security.test.ts` → Block „CSRF-Schutz“; e2e → „0. … ohne Session 401“, „11. Admin-Endpunkte als User → 403“, „12. Admin-Antworten enthalten keine Arbeitszeitdaten“, „12a. Audit-Log enthält keine Datumsangaben aus Exporten (F-2)“, „14. CSRF: ohne/falscher Header, falscher Origin → 403“, „16. Logout invalidiert Session“; `app/src/components/guards.test.tsx` → „Route-Guards“ |
| Arbeitszeitberechnung | 1, 2, 7, 8 | `shared/test/calc.test.ts` → „computeDay“, „Zusammenfassungen“; `shared/test/calc.edge.test.ts` → „Uhrzeit-Grenzen“, „Monatssummen mit fehlenden Tagen“, „buildDashboard mit leerer Datenbasis“; `days.test.ts` → „Dashboard › liefert Kennzahlen …“; `app/src/pages/EntryPage.test.tsx` → „berechnet Anwesenheit, Pause, Netto und Differenz während der Eingabe“; e2e → „7. Wochen- und Monatsliste“, „8. Dashboard-Werte exakt“ |
| Pausen | 1, 2, 7 | `calc.test.ts` → „pauschale Pause wird abgezogen“, „explizite Pause von–bis“; `calc.edge.test.ts` → Block „Pausen-Grenzfälle“; `days.test.ts` → „explizite Pausen (intervals)“, „aktualisiert einen Tag (Pausenmodus Dauer)“; `EntryPage.test.tsx` → „berücksichtigt pauschale Pausen …“ |
| Nachtschichten | 1, 2, 8 | `calc.test.ts` → „Nachtschicht über Mitternacht“, „Pause über Mitternacht …“; `calc.edge.test.ts` → „Nachtschicht über Monats-/Jahreswechsel“, „Sommerzeitumstellung“, „Schaltjahr › Nachtschicht …“; `days.test.ts` → „Folgetag beginnt vor Ende der Nachtschicht ⇒ 409“, „Nachtschicht ragt in bestehenden Folgetag ⇒ 409“; e2e → „6. Woche …“, „6a. Validierung und Überschneidung mit Folge-/Vortag“ |
| Überstunden / Konto | 1, 8 | `calc.test.ts` → „Überstundenkonto mit Startsaldo“; `calc.edge.test.ts` → Block „computeBalance mit Startdatum“; e2e → „8. Dashboard-Werte exakt“ (`balanceMinutes` = Startsaldo 120 − 30) |
| Excel-Export | 6, 8 | `excel/tests/test_export.py` → `test_month_export_values_and_formulas`, `test_year_export_copies_layout`, `test_midnight_and_break_modes`, `test_absences`, `test_range_export_only_fills_days_in_range`, `test_template_cannot_be_overwritten`; e2e → „9. Excel-Export › Export month/year/range/all …“ (Content-Type, Dateiname, `PK`, Zellwerte per openpyxl) |
| Erhalt der Formatierungen | 6 | `test_export.py` → `test_month_export_values_and_formulas` und `test_year_export_copies_layout` (`assert_layout_equal`: Schrift, Rahmen, Füllung, Schutz, Zahlenformate, Spaltenbreiten, Ränder, Druckbereich, verbundene Zellen; Kopf-/Fußzeile bytegenau), `test_xml_wellformed_and_zip_valid`, `test_libreoffice_can_open`, `test_libreoffice_one_page_per_month` |
| Excel-Import | 6, 8 | `excel/tests/test_import.py` → `test_real_files_structure`, `test_real_files_plausible_values`, `test_roundtrip_own_export`, `test_invalid_files`; e2e → „10. Import-Vorschau einer Excel-Datei“, „15a. Import-Commit …“ |
| LDAP-Verbindungsprüfung | 5, 7 | `app/tests/ldap.test.ts` (In-Process-Server mit TLS) → „Verbindungstest: alle Schritte erfolgreich, keine Passwörter in Meldungen“, „Verbindungstest: Zertifikatsfehler, falscher Bind, falscher Base DN, falsches Passwort“, „StartTLS gegen Server ohne TLS …“, „LDAPS gegen Klartext-Port …“, „maskiert Filterwerte nach RFC 4515“, „Admin-Router: GET/PUT/Test mit Validierung und ohne Passwortrückgabe“; `app/src/pages/admin/LdapTab.test.tsx` |
| Akzentfarbe / Einstellungen | 2, 7, 8 | `days.test.ts` → „Einstellungen …“; `app/src/providers/ThemeProvider.test.tsx` → „Akzentfarbe & Theme“; e2e → „5. Einstellungen ändern (Akzentfarbe, Soll)“ |

## 5. Grenzfälle der Berechnung (`shared/test/calc.edge.test.ts`)

| Fall | Erwartung |
|---|---|
| `24:00` als Ende | bis Mitternacht, `crossesMidnight = false` |
| `23:59–00:01` | 2 min, über Mitternacht |
| genau 24 h | `00:00–24:00` bzw. zwei Intervalle mit 24 h Spanne gültig; 24 h + 1 min ungültig; `08:00–08:00` ungültig |
| Pause genau am Intervallrand | gültig; 1 min darüber ungültig; Pause in Lücke ungültig |
| mehrere Pausen | Summe; angrenzend erlaubt, überschneidend abgelehnt |
| Pausendauer = Arbeitszeit | gültig, netto 0 |
| Gutschrift 0 | bleibt 0 (`??`, nicht `||`) |
| Feiertag am Wochenende | Soll 0, kein Ersatztag, Status `free` |
| Nachtschicht Monats-/Jahreswechsel | zählt vollständig zum Beginn-Datum |
| ISO-KW 53 | 2026-W53 (28.12.2026–03.01.2027), Dashboard-Schlüssel `2026-W53` |
| Schaltjahr | 29.02. nur in Schaltjahren, Februar 2028 = 29 Tage |
| Sommerzeit | **Wanduhrzeit ohne DST-Korrektur** (Nachtschicht 22–06 = 8 h auch in Umstellungsnächten); Kalender verschiebt keine Tage |
| Monat mit fehlenden Tagen | fehlende Tage zählen als `missing`, gehen **nicht** in Differenz/Konto ein |
| leeres Dashboard | Konto 0 bzw. Startsaldo, alle Charts vollständig |
| `computeBalance` mit Startdatum | Startdatum und Stichtag inklusive |

## 6. Ende-zu-Ende-Smoke-Test (`app/tests/e2e.smoke.test.ts`)

Ablauf (ein `describe` mit sequenziellen Schritten, gemeinsame Cookie-Jars je Benutzer):
CSRF holen → Benutzer A registriert (admin) → Registrierung deaktiviert (403 `REGISTRATION_DISABLED`) →
A aktiviert Registrierung → Benutzer B registriert (user) → Settings (Akzentfarbe, Soll) → Woche mit
Arbeit, Urlaub, Nachtschicht → Dashboard exakt → Monatsliste → Export Monat/Jahr/Zeitraum/gesamt
(xlsx-Inhalt mit openpyxl prüfen) → Import-Vorschau mit `Arbeitszeiten_2026.xlsx` → Admin-Endpunkte als
User 403 → Admin-Antworten ohne Arbeitszeitdaten → IDOR (fremde Daten, Header-Manipulation, Parameter-
Injection) → CSRF ohne Header 403 → Klartext-Prüfung der DB → Logout.

## 7. Statische Prüfungen

* `npx tsc --noEmit` (backend), `npm run typecheck`.
* Suche nach Klartext-Zugangsdaten (Datenbank-Passwort, Master-Key-Werte aus `.env`) im Quellcode.
* `console.log` mit sensiblen Daten; Logging nur über `logger.ts` (pino, Redaction).
* SQL-Konkatenation: `sql.raw`/`pool.query` mit Template-Strings und Benutzereingaben.
* Abfragen auf `work_entries`, `work_intervals`, `absences`, `user_settings` ohne `user_id`-Filter.
* `dangerouslySetInnerHTML` im Frontend.
* Router-Mounts ohne `requireAuth`/`requireAdmin`.
* Abgleich Frontend-API-Pfade (`frontend/src`) ↔ Backend-Routen (`app/src/server/routes`).

## 8. Abnahmekriterien

* Alle Suites grün; bekannte Fehler sind als `it.fails`/`it.todo` markiert **und** im QA-Bericht geführt.
* Keine Befunde der Schwere „hoch“ offen (Datenleck, IDOR, Klartext in DB, fehlende Authentifizierung).
