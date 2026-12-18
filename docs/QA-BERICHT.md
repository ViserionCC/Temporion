# QA-Bericht – Arbeitszeiterfassung

Stand: 2026-12-14 · QA-Agent · Grundlage: `docs/ARCHITECTURE.md`, `docs/TESTKONZEPT.md`

## 1. Ergebnis der Testsuites (sequenziell ausgeführt, keine parallelen DB-Läufe)

| Suite | Befehl | Ergebnis |
|---|---|---|
| shared (Unit) | `npm test -w shared` | ✅ 2 Dateien, **84 Tests bestanden** (davon 1 `it.fails` = bestätigter Befund F-1) |
| backend (Integration, MariaDB 10.4.32, Präfix `test_`) | `cd backend && npx vitest run` | ✅ 8 Dateien, **148 Tests bestanden** |
| frontend (Komponenten) | `cd frontend && npx vitest run` | ✅ 6 Dateien, **47 Tests bestanden** |
| excel (pytest) | `python -m pytest excel/tests -q` | ✅ **46 bestanden** |
| Typprüfung backend | `cd backend && npx tsc --noEmit` | ✅ keine Fehler (inkl. `test/`) |
| Typprüfung frontend | `npm run typecheck -w frontend` | ✅ keine Fehler |
| Typprüfung shared | `npm run typecheck -w shared` | ✅ keine Fehler |

Ausgabe-Auszüge:

```
shared   : Test Files 2 passed (2) · Tests 84 passed (84)
backend  : ✓ test/e2e.smoke.test.ts (24 tests) 11262ms · ✓ auth (15) · ✓ isolation (9) · ✓ days (15)
           ✓ ldap (32) · ✓ security (19) · ✓ crypto (22)  →  Test Files 8 passed (8) · Tests 148 passed (148)
frontend : Test Files 6 passed (6) · Tests 47 passed (47)
excel    : 46 passed in 16.08s
```

Frühere, nicht reproduzierbare Fehlschläge (siehe B-1/B-2): e2e mit 401/500 und
„Table 'azb.test_work_entries' doesn't exist“ sowie pytest `PermissionError` – Ursache waren parallel
laufende Testläufe anderer Agents, nicht der Produktcode. `ldap.test.ts` schlug im ersten Lauf (während
der LDAP-Agent noch arbeitete) mit 5 Tests + ldapjs-Parserfehler fehl; danach 4 Läufe in Folge 32/32 grün → behoben.

## 2. Neue QA-Tests

* `shared/test/calc.edge.test.ts` – 59 Grenzfall-Tests (24:00, 23:59–00:01, genau 24 h, Pausen am Rand,
  mehrere Pausen, Pausendauer = Arbeitszeit, Gutschrift 0, Feiertag am Wochenende, Nachtschicht über
  Monats-/Jahreswechsel, ISO-KW 53, Schaltjahr, Sommerzeit, Monatssummen mit Lücken, leeres Dashboard,
  `computeBalance` mit Startdatum).
* `backend/test/e2e.smoke.test.ts` – 24 Schritte: CSRF → Erstregistrierung (Admin) → Registrierung
  gesperrt → Admin aktiviert → zweiter Benutzer (User) → Settings → Woche inkl. Urlaub und Nachtschicht
  → 409 bei Überschneidung (beide Richtungen) → Wochen-/Monatsliste → Dashboard exakt → Export
  Monat/Jahr/Zeitraum/gesamt (Content-Type, Dateiname, `PK`, Zellwerte per openpyxl inkl.
  zwischengespeicherter Formelwerte) → Import-Vorschau `Arbeitszeiten_2026.xlsx` → Admin-Endpunkte als
  User 403 → Admin-Antworten ohne Arbeitszeitdaten → Audit-Log ohne Datumswerte → IDOR/Header-Manipulation
  → CSRF (ohne/falscher Header, fremder Origin, fremdes Token) → DB ohne Klartext → Import-Commit →
  Logout/Login.

**Dokumentiertes Verhalten Sommerzeit:** Berechnung in Wanduhrzeit ohne DST-Korrektur. Eine Nachtschicht
22:00–06:00 zählt in den Umstellungsnächten (29.03./25.10.2026) 8:00 h, real gearbeitet 7 h bzw. 9 h.
Kalenderfunktionen rechnen mit UTC-Mitternacht und verschieben keine Tage.

## 3. Befunde

| ID | Schwere | Ort | Status |
|---|---|---|---|
| F-2 | Mittel | `backend/src/routes/export.ts:50` → Audit | **behoben** während QA (Filter in `services/audit.ts`), Regressionstest e2e „12a“ |
| B-1 | Mittel (Testinfrastruktur) | `backend/test/helpers.ts` `resetDatabase`, e2e | offen |
| B-2 | Niedrig (Testinfrastruktur) | `excel/tests` (feste Dateien in `excel/tests/output/`) | offen |
| F-1 | Niedrig | `shared/src/defaults.ts:57` `mergeSettings` | offen, `it.fails` |
| D-1 | Niedrig | `docs/EXCEL.md` fehlt | offen |
| H-1 | Hinweis | `shared/src/calc.ts` `validateDayInput` (Pausendauer ohne Intervalle) | Verhalten dokumentiert |
| H-2 | Hinweis | `shared/src/calc.ts` `statusFor`/`computeDay` (Eintrag nur mit Bemerkung) | Verhalten dokumentiert |
| H-3 | Hinweis | `backend/src/middleware/error.ts` (413 mit Code `VALIDATION_ERROR`) | Vertragsabweichung |
| H-4 | Hinweis | Zeitzonenprüfung Frontend ↔ Backend | gering |
| H-5 | Hinweis | Vertrag nennt `exportRouter` in `backend/src/excel/index.ts`, tatsächlich `backend/src/routes/export.ts` | Doku |

### F-2 – Exportzeitraum im Audit-Log (behoben)
* **Reproduktion:** Benutzer B exportiert `GET /api/export?mode=range&from=2026-11-09&to=2026-11-15`;
  Admin ruft `GET /api/admin/audit-logs` auf.
* **Erwartet:** keine Datums-/Arbeitszeitdaten anderer Benutzer für Admins, kein Klartext in `audit_logs`.
* **Tatsächlich (vor der Behebung):** `details = {"mode":"range","from":"2026-11-09","to":"2026-11-15",…}` – Admin sieht,
  für welche Tage B exportiert hat; Klartext in der DB.
* **Behebung:** `services/audit.ts` filtert jetzt Schlüssel (`from`, `to`, `date`, …) und Werte, die wie
  Datum/Uhrzeit aussehen. Der Aufruf in `export.ts:50` übergibt `from`/`to` weiterhin. Empfehlung: dort
  gar nicht erst übergeben (Defense in depth). Regressionstest: e2e „12a“ und Schritt 15 (DB-Klartext inkl. `audit_logs`).

### B-1 – Parallele Testläufe zerstören die gemeinsamen `test_`-Tabellen
* **Reproduktion:** zwei `npx vitest run` in `backend` gleichzeitig. Jeder Lauf droppt in `beforeAll`
  alle `test_%`-Tabellen.
* **Wirkung:** zufällige 401/500 und `ER_NO_SUCH_TABLE` mitten im Lauf (bei der QA mehrfach beobachtet).
* **Vorschlag:** Lauf-spezifisches Präfix (z. B. `test_<pid>_`, setup-env) oder `SELECT GET_LOCK('azb_test', 600)`
  zu Beginn von `resetDatabase` bzw. eine `globalSetup`-Sperre; in CI nur ein Lauf je Datenbank.

### B-2 – Excel-Tests schreiben feste Dateinamen
* **Reproduktion:** zwei `pytest excel/tests` gleichzeitig → `PermissionError: [WinError 32] … excel\tests\output\breaks_2026-04.xlsx`
  bzw. `lo_pages.xlsx.tmp` (`test_midnight_and_break_modes`, `test_libreoffice_one_page_per_month`).
* **Vorschlag:** Fixture `output_dir` auf `tmp_path` umstellen. Außerdem gehört `excel/tests/output/` nicht in das Repository/Build (`.gitignore`).

### F-1 – `mergeSettings` übernimmt explizit `undefined` gesetzte Schlüssel
* **Eingabe:** `mergeSettings({ accentColor: undefined })`
* **Erwartet:** `accentColor === DEFAULT_SETTINGS.accentColor` (`'#4f46e5'`)
* **Tatsächlich:** `accentColor === undefined` (Spread `{...DEFAULT_SETTINGS, ...p}` überschreibt).
* **Risiko:** gering – JSON transportiert kein `undefined`, zod (`.partial()`) lässt fehlende Schlüssel weg.
  Relevant nur bei internem Aufruf mit zusammengesetzten Objekten (Frontend-Formulare).
* **Vorschlag:** in `mergeSettings` `undefined`-Werte vor dem Spread entfernen
  (`Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined))`).
* **Test:** `shared/test/calc.edge.test.ts` → „mergeSettings › explizit undefined überschreibt Standardwerte nicht“ (`it.fails`).

### D-1 – `docs/EXCEL.md` fehlt
Vertrag und `excel/azb_excel/export.py` verweisen darauf („Export-Eingabe“, Zellzuordnung). Die
Zellzuordnung wurde für die e2e-Prüfung aus `export.py` übernommen: Blatt „<Monat> <Jahr>“, `G1` = Name,
`I1` = „Monat: …“, Zeile = Tag + 2, `B` Wochentag, `C/D` Beginn/Ende 1, `E` Pause, `F/G` Beginn/Ende 2,
`H` Tagesarbeitszeit (Formel + zwischengespeicherter Wert), `I` Notizen; Abwesenheit als Text in `C`
(z. B. „URLAUB“). **Vorschlag:** Excel-Agent legt `docs/EXCEL.md` an.

### H-1 – Abwesenheitstag mit Pausenmodus „Dauer“
`validateDayInput` lehnt `breakMode:'duration', breakMinutes:30` ohne Intervalle ab
(„Pausendauer ist länger als die Arbeitszeit.“). Das Frontend setzt beim Wechsel auf „Dauer“ die
Standardpause; wer danach nur Urlaub einträgt, bekommt einen 400er. Fachlich korrekt, aber die Meldung ist missverständlich.
**Vorschlag:** im Frontend bei leerer Intervallliste `breakMinutes` ignorieren bzw. auf 0 setzen.
Test: `calc.edge.test.ts` → „Pausendauer > 0 ohne Arbeitsintervalle …“.

### H-2 – Eintrag nur mit Bemerkung
Ein Tag nur mit Notiz (ohne Zeiten/Abwesenheit) hat den Status `recorded`, Ist 0 und eine Differenz von **−Soll**.
Eine Notiz wie „Arzt“ verringert so das Konto um das volle Tagessoll. Das ist konsistent („erfasst, 0 gearbeitet“),
für Benutzer aber eventuell überraschend. **Vorschlag:** Hinweis in der UI oder Status `note`.
Test: `calc.edge.test.ts` → „Eintrag nur mit Bemerkung zählt als erfasst …“.

### H-3 – 413 mit Code `VALIDATION_ERROR`
`middleware/error.ts`: `entity.too.large` → Status 413, Code `VALIDATION_ERROR`. Laut Vertrag gehört
`VALIDATION_ERROR` zu 400. Unkritisch; der Vertrag sollte das ergänzen.

### H-4 – Zeitzonenprüfung
Frontend (`WorktimeTab.tsx`) akzeptiert jede von `Intl.DateTimeFormat` akzeptierte Zone, Backend
(`validation.ts`) nur `Intl.supportedValuesOf('timeZone')` + UTC. Alias-Zonen (z. B. `Europe/Kiev`)
passieren das Frontend, werden aber vom Backend mit 400 abgelehnt. Die Auswahl erfolgt jedoch über eine Liste → gering.

## 4. Statische Prüfungen

| Prüfung | Ergebnis |
|---|---|
| Klartext-Zugangsdaten (das Datenbank-Passwort, Werte von `MASTER_KEY`/`DB_PASSWORD` aus `.env`) in Code/Doku | ✅ keine. Treffer „Passwort123“ nur als Sperrlisten-Beispiel (`backend/test/security.test.ts:74`, `docs/SECURITY.md:140`) |
| `console.log` mit sensiblen Daten | ✅ nur CLI-Ausgaben (`db/migrate.ts`, `scripts/rotate-master-key.ts`: Zähler/Key-IDs); `frontend/src/components/ErrorBoundary.tsx:18` loggt Renderfehler (Hinweis: kann im Browser Komponentendaten zeigen, nur lokal) |
| SQL-Konkatenation | ✅ `db.raw` nur mit konstantem SQL (`services/system.ts:50,57`); Tests nutzen `??`-Platzhalter |
| `user_id`-Filter auf `work_entries`/`work_intervals`/`absences`/`user_settings` | ✅ alle Abfragen in `services/days.ts`, `services/settings.ts` mit `user_id`; `services/users.ts:254–257` löscht gezielt die Daten des Zielbenutzers (Admin-Löschung, beabsichtigt) |
| `dangerouslySetInnerHTML` / `innerHTML` / `eval` | ✅ keine |
| Endpunkte ohne `requireAuth` | ✅ öffentlich nur `/health`, `/auth/csrf`, `/auth/status`, `/auth/register`, `/auth/login`; alle anderen Router in `app.ts` hinter `requireAuth` (+ `requireAdmin` für `/admin`, `/admin/ldap`); `/auth/logout`, `/auth/me`, `/auth/password` mit `requireAuth` |
| Python-Aufruf | ✅ `spawn` ohne Shell, Timeout, Temp-Verzeichnis wird gelöscht, stderr nicht an Client |
| Browser-Speicher | ✅ `localStorage` nur Theme und Akzentfarbe (`frontend/src/lib/theme.ts`) |

## 5. Abgleich Frontend-API-Aufrufe ↔ Backend-Routen

| Frontend (`frontend/src`) | Backend | Ergebnis |
|---|---|---|
| `AuthProvider`: GET `/auth/me`, `/auth/status`; POST `/auth/login` `{username,password,method}`, `/auth/register` `{username,email,password,passwordConfirm}`, `/auth/logout` | `routes/auth.ts` (strict-Schemas) | ✅ Felder identisch |
| `useSettings`: GET/PUT `/settings` (Teilobjekte aus `AppearanceTab`/`WorktimeTab`), PUT `/profile` `{username?,email?}`, PUT `/auth/password` | `routes/settings.ts` (`settingsPatchSchema` strict), `routes/profile.ts`, `routes/auth.ts` | ✅ alle Schlüssel im Schema vorhanden |
| `useDays`: GET `/days?from&to`, GET/PUT/DELETE `/days/:date` (`toDayInput` → genau die Felder von `dayInputSchema`) | `routes/days.ts` | ✅ |
| `useDashboard`: GET `/dashboard` | `routes/dashboard.ts` | ✅ |
| `useImportExport`: GET `/export?mode…` (Download, Dateiname aus Content-Disposition), POST `/import/preview` (multipart `file`), POST `/import/commit` `{days:[{date,input}],overwrite}` | `routes/export.ts`, `routes/import.ts` | ✅ (Commit wird in e2e 15a mit echter Vorschau geprüft) |
| `useAdmin`: `/admin/users` (GET/PATCH/DELETE), `/admin/system` (GET/PUT), `/admin/system/info`, POST `/admin/system/db-test`, `/admin/audit-logs?limit&offset`, `/admin/ldap` (GET), PUT/POST `/admin/ldap/:kind(/test)` | `routes/admin.ts`, `ldap/routes.ts` | ✅ |

Keine Abweichungen bei Pfaden, Methoden oder Request-Bodies gefunden.

## 6. Empfehlungen (Priorität)

1. **B-1** Test-DB-Sperre/eigenes Präfix pro Lauf (verhindert sporadisch rote Builds).
2. **F-2-Nachzug:** `from`/`to` in `routes/export.ts` nicht mehr an `audit()` übergeben.
3. **B-2** pytest-Ausgaben nach `tmp_path`.
4. **D-1** `docs/EXCEL.md` anlegen.
5. **F-1** `mergeSettings` gegen `undefined` härten, danach `it.fails` → `it`.
6. H-1/H-2 UX-Hinweise, H-3/H-5 Vertrag nachziehen.
