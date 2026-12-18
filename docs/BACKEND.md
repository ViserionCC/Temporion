# Backend (`@azb/backend`)

Node.js + TypeScript, Express 5, MySQL/MariaDB über knex (mysql2). Verbindlicher Vertrag: `docs/ARCHITECTURE.md`.

## Module

| Pfad | Inhalt |
|---|---|
| `src/server.ts` | Start: `initCrypto()`, Migrationen (`latest`), HTTP-Server auf `PORT`, Session-Bereinigung alle 15 min, graceful shutdown (SIGINT/SIGTERM) |
| `src/app.ts` | `createApp()` – Middleware-Kette und Router (auch für supertest) |
| `src/config.ts` | Umgebungsvariablen (zod) |
| `src/errors.ts` | `AppError`, `Errors.*` |
| `src/logger.ts` | pino mit Redaction (`security/logRedact`), `describeError()` (DB-Fehler nur Code/Nr.) |
| `src/validation.ts` | zod-Schemas (deutsche Meldungen via `z.locales.de()`), Datum/Uhrzeit/Settings/Tag |
| `src/db/knex.ts` | `db`, `tbl()` (Präfix `DB_TABLE_PREFIX`), UTC, utf8mb4 |
| `src/db/migrations/` | `001_initial.ts` (alle Tabellen + Seed), `index.ts` (programmatische Liste) |
| `src/db/migrator.ts` | `runMigrations()`, `rollbackMigrations()`, `migrationStatus()` |
| `src/db/migrate.ts` | CLI (`latest` \| `rollback` \| `rollback-all` \| `status`) |
| `src/auth/sessions.ts` | Session-Token (32 Byte, Cookie `azb_sid`, DB nur sha256), gleitender Ablauf, max. 7 Tage |
| `src/auth/service.ts` | Registrierung (atomarer Erst-Admin), Login lokal/LDAP/AD, Passwortänderung |
| `src/middleware/auth.ts` | `requireAuth`, `requireAdmin`, Typ `req.user` |
| `src/middleware/error.ts` | 404 für `/api/*`, zentraler Error-Handler (Vertrags-JSON) |
| `src/services/days.ts` | Tage lesen/speichern/löschen (verschlüsselt), Re-Encryption-Hook für DEK-Rotation |
| `src/services/settings.ts` | Benutzereinstellungen (verschlüsselt) |
| `src/services/users.ts` | Benutzer, E-Mail (Systemschlüssel), Admin-Aktionen, Crypto-Shredding |
| `src/services/audit.ts` | Audit-Log (ohne sensible Daten) |
| `src/services/system.ts` | Systemeinstellungen, Systeminfo, DB-Test, Python-Check |
| `src/routes/*.ts` | `auth`, `profile`, `settings`, `days`, `dashboard`, `admin` (+ `export`/`import` vom Excel-Modul) |

Fremde Module: `crypto/`, `security/` (Security), `ldap/` (LDAP), `excel/`, `routes/export.ts`, `routes/import.ts` (Excel).

### Middleware-Reihenfolge

`trust proxy` → `securityHeaders` → pino-http (nur Methode/Pfad/Status, keine Bodies/Query/Cookies) →
`express.json({ limit: '1mb' })` → `cookieParser` → `/api`: `apiLimiter` → `csrfProtection` → Router →
404 → (production: `frontend/dist` statisch + SPA-Fallback) → Error-Handler.

### Datenhaltung

* Arbeitstage: `work_entries` (`{date, note, breakMode, breakMinutes}`), `work_intervals` (`kind` work/break,
  `position`, `{start, end}`), `absences` (`{date, type, creditedMinutes, note}`); alles AES-256-GCM mit dem DEK
  des Benutzers, AAD `"<tabelle>:<userId>:<id>"`. `day_key = blindIndex(userId, date, 'day')`.
* Tag nur mit Abwesenheit (ohne Intervalle/Notiz) ⇒ nur `absences`-Zeile. `PUT` mit leerem Tag ⇒ Tag wird gelöscht.
* Speichern in einer Transaktion (alte Zeilen `FOR UPDATE` sperren, löschen, neu einfügen); verschlüsselt wird vorher.
* Überschneidungsprüfung mit Vor- und Folgetag (`checkOverlapWithNextDay`) ⇒ 409.
* Lesen: alle Zeilen des Benutzers (`WHERE user_id = ?`), entschlüsseln, im Speicher nach Datum filtern.
* Sämtliche Abfragen auf persönliche Daten verwenden ausschließlich `req.user.id`.

### Authentifizierung

* Erstregistrierung: Transaktion + `SELECT … FROM app_settings WHERE id=1 FOR UPDATE`; erster Benutzer wird
  `admin`, danach `admin_initialized=1`, `registration_enabled=0`.
* Login: lokal mit `verifyPassword`; bei unbekanntem Benutzer wird ein Dummy-Hash geprüft (gleichmäßige Laufzeit).
  LDAP/AD über `ldapAuthenticate`, Auto-Provisioning als `user` (`external_id_hash = systemBlindIndex(externalId,
  'ldap-external:<kind>')`). Lokale Konten haben Vorrang: Namenskollision ⇒ kein Verzeichnis-Login.
  Deaktivierte Benutzer ⇒ 401 mit generischer Meldung. Verzeichnis technisch nicht erreichbar ⇒ 503 (vom LDAP-Modul).
* Audit: `auth.login`, `auth.login_failed` (Benutzername, Methode, Grund – nie Passwort), `user.register`, …

## Start

```bash
npm run dev -w backend        # tsx watch, lädt ../.env
npm run build -w backend      # tsup → backend/dist
npm start -w backend          # node dist/server.js (führt Migrationen automatisch aus)
```

## Migrationen

```bash
npm run migrate -w backend                    # latest
npm run migrate -w backend -- status
npm run migrate -w backend -- rollback        # letzter Batch (nur eigene Tabellen)
```

Migrationstabelle: `${DB_TABLE_PREFIX}knex_migrations`. Neue Migrationen in `src/db/migrations/` anlegen und in
`src/db/migrations/index.ts` eintragen (programmatische Quelle, funktioniert auch im tsup-Bundle).

## Tests

```bash
cd backend && npx vitest run      # bzw. npm test -w backend
npx tsc --noEmit                  # Typecheck
```

* `test/setup-env.ts` erzwingt `DB_TABLE_PREFIX=test_`. `test/helpers.ts › resetDatabase()` droppt **nur**
  Tabellen mit Präfix `test_` und migriert neu.
* `test/auth.test.ts` – parallele Erstregistrierung (10 Requests ⇒ genau 1 Admin), Registrierung danach aus,
  Login/Logout, falsches Passwort, deaktivierter Benutzer, CSRF, Passwortänderung, Profil.
* `test/days.test.ts` – CRUD, Validierung, Nachtschicht, Überschneidung ⇒ 409, Dashboard, Settings, Verschlüsselung in der DB.
* `test/isolation.test.ts` – Mandantentrennung/IDOR, Admin ohne Zugriff auf fremde Arbeitszeitdaten, 403 für Nicht-Admins, Crypto-Shredding.
