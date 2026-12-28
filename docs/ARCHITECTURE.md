# Architektur & Schnittstellenvertrag

Dieses Dokument ist der **verbindliche Vertrag** zwischen allen Teilen der Anwendung.
Änderungen am Vertrag nur durch den Lead Developer.

## 1. Überblick

```
arbeitsaufzeichung/
├── shared/      @azb/shared – Typen (API-Vertrag), Berechnungslogik, Datum, Feiertage, Formatierung
├── app/         @azb/app – TanStack Start (TanStack Router, Vite, Nitro), React 19, TypeScript
│   ├── src/routes/             dateibasierte Seiten (__root, _public/*, _app/*) und die API-Route api.$.ts
│   ├── src/pages, components,  Oberfläche (Tailwind CSS v4, Radix UI), Hooks, Provider
│   │   hooks, providers, lib
│   ├── src/start.ts            Request-Middleware: Sicherheits-Header mit CSP-Nonce für HTML
│   ├── src/server/             alles Serverseitige
│   │   ├── app.ts                  Hono-App createApp() (Router-Zusammenbau, Middleware-Reihenfolge)
│   │   ├── startup.ts, nitro-plugin.ts  Start: Krypto prüfen, Migrationen, Aufräum-Timer, Shutdown
│   │   ├── config.ts               Umgebungsvariablen (zod-validiert)
│   │   ├── db/                     Drizzle-Schema (schema.ts), Verbindung, SQL-Migrationen, Migrationsläufer
│   │   ├── crypto/                 Envelope-Verschlüsselung (AES-256-GCM, DEK pro Benutzer)
│   │   ├── security/               Argon2id, CSRF, Rate Limiting, Security-Header
│   │   ├── auth/, ldap/, excel/    Sitzungen/Login, LDAP/AD, Node-Brücke zum Python-Excel-Modul
│   │   ├── services/               Fachlogik (days, settings, users, audit, system)
│   │   ├── routes/                 Hono-Router, middleware/ (requireAuth, requireAdmin, Fehlerbehandlung)
│   │   └── http/                   Request-Kontext (Client-IP, Benutzer), Body-/Upload-Helfer
│   ├── scripts/                rotate-master-key.ts (wird mit tsup nach .output/cli gebündelt)
│   └── tests/                  Server-Integrationstests (echte DB, Präfix test_)
├── excel/       Python 3 + openpyxl: Export in Originalvorlage, Import der Alt-Dateien
│   └── templates/Arbeitszeitaufzeichung_Vorlage.xlsx   (Kopie der Originalvorlage, nur lesend)
└── docs/        Dokumentation
```

* Dev: `npm run dev` startet Vite mit Hot Reload auf `http://localhost:5173` (Oberfläche **und** API, gleiche Origin);
  dafür `APP_ORIGIN=http://localhost:5173` in `.env`.
* Produktion: `npm run build && npm start` – Nitro startet `app/.output/server/index.mjs` (Oberfläche + API auf einem Port).
* Die Seiten werden im Browser gerendert (`defaultSsr: false`); der Server liefert nur die HTML-Hülle. Entschlüsselte
  Daten gelangen so nie ins ausgelieferte HTML.
* Die REST-API (Pfade, Formate, Fehlercodes, siehe unten) ist unabhängig vom Framework dokumentiert und unverändert.

## 2. Konventionen

* Sprache der Oberfläche und aller Fehlermeldungen: **Deutsch**. Zeitzone **Europe/Vienna**.
* API-JSON: camelCase. Datum `YYYY-MM-DD`, Uhrzeit `HH:mm` (24 h), Dauern in **Minuten** (int).
* UI-Anzeige: Datum `TT.MM.JJJJ`, Zeiten 24 h, Dauern `H:MM` (`formatMinutes` aus shared).
* DB: snake_case-Spalten; die Tabellen sind in `app/src/server/db/schema.ts` definiert (Drizzle, camelCase-Felder), der Name
  trägt automatisch den `DB_TABLE_PREFIX`.
* Alle Typen, die über die API gehen, kommen aus `@azb/shared` (`shared/src/types.ts`).
* Berechnungen ausschließlich über `@azb/shared` (`computeDay`, `buildDaySummaries`, `summarizePeriod`,
  `computeBalance`, `buildDashboard`, `validateDayInput`, `checkOverlapWithNextDay`, `targetForDate`).
* Fehlerformat (Status ≥ 400): `{ "error": { "code": "...", "message": "deutscher Text", "details"?: ... } }`
  Codes: `VALIDATION_ERROR` 400 (413 bei zu großer Anfrage), `UNAUTHORIZED` 401, `CSRF_INVALID` 403, `FORBIDDEN` 403, `NOT_FOUND` 404,
  `CONFLICT` 409, `RATE_LIMITED` 429, `REGISTRATION_DISABLED` 403, `INTERNAL` 500.
  Backend wirft `new AppError(status, code, message, details?)` aus `app/src/server/errors.ts`.
  Interne Fehler: keine Stacktraces/SQL an den Client, Logging ohne sensible Daten.

## 3. Authentifizierung & Sessions

* Serverseitige Sessions in Tabelle `sessions`. Cookie `azb_sid` (zufällige 32 Byte, base64url),
  in DB nur `sha256(token)` gespeichert. `HttpOnly`, `SameSite=Strict`, `Secure` (prod/`COOKIE_SECURE`), `Path=/`.
  Ablauf: `SESSION_TTL_HOURS` (gleitend, max. 7 Tage absolut). Logout löscht Session. Passwortänderung
  löscht alle anderen Sessions des Benutzers. Deaktivierte Benutzer: alle Sessions sofort ungültig.
* CSRF: Double-Submit-Token. `GET /api/auth/csrf` setzt Cookie `azb_csrf` (nicht HttpOnly, SameSite=Strict)
  und liefert `{ csrfToken }`. Jeder Request mit Methode POST/PUT/PATCH/DELETE muss Header
  `X-CSRF-Token` = Cookie-Wert senden (konstantzeitiger Vergleich), zusätzlich Origin/Referer-Prüfung
  gegen `APP_ORIGIN` bzw. Host. Gilt auch für Login/Registrierung.
* Benutzer im Request-Kontext (`userOf(c)`, gesetzt durch `requireAuth` aus `app/src/server/middleware/auth.ts`):
  `{ id: number; username: string; email: string; role: 'admin'|'user'; authSource: 'local'|'ldap'|'ad' }`.
* Erstregistrierung atomar: Transaktion + `SELECT … FROM app_settings WHERE id=1 FOR UPDATE`.
  Ist `admin_initialized = 0`, wird der neue Benutzer `admin` und das Flag gesetzt – sonst `user`.
  Registrierung bei `registration_enabled = 0` nur, solange `admin_initialized = 0`.
  Nach der Ersteinrichtung wird `registration_enabled` **standardmäßig auf 0** gesetzt (Admin kann es aktivieren).
* LDAP/AD-Benutzer werden beim ersten erfolgreichen Login als `user` angelegt (`auth_source = ldap|ad`,
  `password_hash = NULL`) – **nie automatisch admin**. Lokale Benutzer melden sich lokal an; ein
  lokaler Account wird nie durch LDAP ersetzt (Kollision Benutzername → Login nur lokal).

## 4. Verschlüsselung (Modul `app/src/server/crypto`, Eigentümer: Security-Agent)

* Master Key (KEK): `MASTER_KEY` (Base64, 32 Byte), Kennung `MASTER_KEY_ID`; alte Keys für Rotation in
  `MASTER_KEYS_PREVIOUS` (`id:base64,id:base64`). Nie in DB/Code/Logs.
* Pro Benutzer ein zufälliger 256-bit DEK, mit AES-256-GCM unter dem Master Key gewrappt
  (AAD = `dek:<userId>:<keyVersion>`), gespeichert in `encryption_keys`.
* Vom DEK per HKDF-SHA256 abgeleitet: Verschlüsselungsschlüssel (`info = "azb-enc"`) und
  Blind-Index-Schlüssel (`info = "azb-idx"`).
* Systemschlüssel (für LDAP-Bind-Passwörter und E-Mail-Adressen): HKDF aus Master Key (`info = "azb-system-enc"`
  / `"azb-system-idx"`).
* Envelope-Format (String): `v1.<keyVersion>.<iv b64url 12 Byte>.<ciphertext||tag b64url>`;
  System: `s1.<masterKeyId>.<iv>.<ct||tag>`. Jeder Datensatz eigener zufälliger IV, 16-Byte-Tag.
* AAD bindet Chiffrat an Tabelle, Benutzer und Datensatz: `"<table>:<userId>:<recordId>"`
  (z. B. `work_entries:7:3f2a…`). Vertauschen/Manipulieren ⇒ Entschlüsselung schlägt fehl.

**Schnittstelle (`app/src/server/crypto/index.ts`):**

```ts
export function initCrypto(): void;                                   // validiert ENV, wirft bei Fehler
export async function createUserKey(trx: Knex.Transaction, userId: number): Promise<void>;
export async function encryptForUser(userId: number, data: unknown, aad: string, trx?: Knex.Transaction): Promise<string>; // JSON.stringify(data)
export async function decryptForUser<T = unknown>(userId: number, envelope: string, aad: string, trx?: Knex.Transaction): Promise<T>;
export async function blindIndex(userId: number, value: string, purpose: string, trx?: Knex.Transaction): Promise<string>; // hex(HMAC-SHA256)
export function systemEncrypt(plaintext: string, aad: string): string;
export function systemDecrypt(envelope: string, aad: string): string;
export function systemBlindIndex(value: string, purpose: string): string;  // hex
export async function deleteUserKeys(trx: Knex.Transaction, userId: number): Promise<void>; // Crypto-Shredding
export async function getEncryptionStatus(): Promise<SystemInfo['encryption']>;
export class DecryptionError extends Error {}
```
Rotation: `npm run rotate-master-key` (Script `app/scripts/rotate-master-key.ts`) wrappt alle DEKs
mit dem aktiven Master Key neu; zusätzlich ist DEK-Rotation pro Benutzer über `key_version` vorgesehen.

**Sicherheitsmodul (`app/src/server/security/`, Eigentümer: Security-Agent):**

```ts
// password.ts
export async function hashPassword(pw: string): Promise<string>;           // Argon2id
export async function verifyPassword(hash: string, pw: string): Promise<boolean>;
export function validatePasswordPolicy(pw: string, ctx?: { username?: string; email?: string }): string[]; // deutsche Meldungen
// csrf.ts
export function issueCsrfToken(req, res): string;     // setzt Cookie azb_csrf
export const csrfProtection: RequestHandler;           // prüft Header/Cookie + Origin für unsichere Methoden
// rateLimit.ts
export const loginLimiter: RequestHandler; export const registerLimiter: RequestHandler; export const apiLimiter: RequestHandler;
// headers.ts
export function securityHeaderMap(opts?): Record<string,string>; // strikte CSP (self + Nonce), HSTS in production
```

## 5. Datenbank (Eigentümer Migrationen: Backend-Agent)

SQL-Migrationen in `app/src/server/db/migrations.ts` (001–006, `{p}` = Tabellenpräfix), Läufer `db/migrate.ts` mit
Datenbank-Lock. Die Migrationstabelle heißt weiter `${prefix}knex_migrations` (Format der früheren Installation),
damit bestehende Datenbanken nahtlos weiterlaufen.
Die App legt nur eigene Tabellen an und verändert keine fremden Tabellen.
Persönliche Arbeitszeitdaten liegen **ausschließlich verschlüsselt** in `payload_enc`-Spalten.

| Tabelle | Spalten |
|---|---|
| `app_settings` | `id` TINYINT PK (=1), `admin_initialized` BOOL, `registration_enabled` BOOL, `updated_at` |
| `roles` | `id` TINYINT PK, `name` VARCHAR(32) UNIQUE (`admin`, `user`) |
| `users` | `id` INT PK AI, `username` VARCHAR(64), `username_lower` VARCHAR(64) UNIQUE, `email_enc` TEXT, `email_hash` CHAR(64) UNIQUE NULL, `password_hash` VARCHAR(255) NULL, `role_id` FK roles, `auth_source` ENUM(local,ldap,ad), `external_id_hash` CHAR(64) NULL, `active` BOOL, `created_at`, `updated_at`, `last_login_at` NULL |
| `sessions` | `id` CHAR(64) PK (sha256), `user_id` FK CASCADE, `created_at`, `last_seen_at`, `expires_at`, `ip` VARCHAR(45) |
| `encryption_keys` | `id` INT PK AI, `user_id` FK CASCADE, `key_version` INT, `wrapped_dek` TEXT, `master_key_id` VARCHAR(32), `status` ENUM(active,retired), `created_at`, `rotated_at` NULL; UNIQUE(user_id,key_version) |
| `user_settings` | `user_id` PK FK CASCADE, `payload_enc` MEDIUMTEXT (UserSettings), `updated_at` |
| `work_entries` | `id` CHAR(36) PK (UUID), `user_id` FK CASCADE, `day_key` CHAR(64), `payload_enc` TEXT (`{date, note, breakMode, breakMinutes}`), `created_at`, `updated_at`; UNIQUE(user_id, day_key) |
| `work_intervals` | `id` CHAR(36) PK, `entry_id` FK work_entries CASCADE, `user_id` FK, `kind` ENUM(work,break), `position` INT, `payload_enc` TEXT (`{start,end}`) |
| `absences` | `id` CHAR(36) PK, `user_id` FK CASCADE, `day_key` CHAR(64), `payload_enc` TEXT (`{date,type,creditedMinutes,note}`), `created_at`, `updated_at`; UNIQUE(user_id, day_key) |
| `ldap_settings` | `kind` ENUM(ldap,ad) PK, `enabled` BOOL, `config_json` TEXT (LdapConfig ohne Passwort), `bind_password_enc` TEXT NULL (systemEncrypt, AAD `ldap_settings:<kind>`), `updated_at`, `updated_by` NULL |
| `audit_logs` | `id` BIGINT PK AI, `actor_user_id` INT NULL, `action` VARCHAR(64), `target_type` VARCHAR(32) NULL, `target_id` VARCHAR(64) NULL, `ip` VARCHAR(45) NULL, `details` TEXT NULL (JSON, keine sensiblen Daten), `created_at`; INDEX(created_at) |

* `day_key = blindIndex(userId, date, 'day')` – ermöglicht Eindeutigkeit pro Tag ohne Klartextdatum.
* AAD: `work_entries:<userId>:<id>`, `work_intervals:<userId>:<id>`, `absences:<userId>:<id>`,
  `user_settings:<userId>:settings`, E-Mail: `systemEncrypt(email, 'users:email')`, `email_hash = systemBlindIndex(lower(email),'email')`.
* Abfragen auf persönliche Daten **immer** mit `WHERE user_id = req.user.id`. Datumsfilter erfolgt nach
  dem Entschlüsseln im Speicher (Datenmenge pro Benutzer klein).

**Service-Schnittstellen (Backend-Agent, von anderen Modulen genutzt):**

```ts
// app/src/server/db/index.ts
export const db: Knex; export function tbl(name: string): string;
// app/src/server/services/days.ts
export async function listDayRecords(userId: number, from?: ISODate, to?: ISODate): Promise<DayRecord[]>; // sortiert aufsteigend
export async function getDayRecord(userId: number, date: ISODate): Promise<DayRecord | null>;
export async function upsertDay(userId: number, date: ISODate, input: DayInput): Promise<DayRecord>; // validiert, prüft Überschneidungen
export async function deleteDay(userId: number, date: ISODate): Promise<void>;
// app/src/server/services/settings.ts
export async function getUserSettings(userId: number): Promise<UserSettings>; // mergeSettings(...)
// app/src/server/services/audit.ts
export async function audit(req: Request | null, action: string, target?: { type: string; id: string | number }, details?: Record<string, unknown>): Promise<void>;
// app/src/server/middleware/auth.ts
export const requireAuth: RequestHandler; export const requireAdmin: RequestHandler;
// app/src/server/errors.ts
export class AppError extends Error { constructor(status: number, code: string, message: string, details?: unknown) }
```

## 6. REST-API

Alle Pfade unter `/api`. Auth = Session erforderlich, Admin = Rolle admin.

| Methode & Pfad | Zugriff | Request → Response |
|---|---|---|
| GET `/health` | öffentlich | `{ ok: true }` |
| GET `/auth/csrf` | öffentlich | → `{ csrfToken }` |
| GET `/auth/status` | öffentlich | → `AuthStatus` |
| POST `/auth/register` | öffentlich, Rate-Limit | `{ username, email, password, passwordConfirm }` → `{ user: PublicUser }` (201, eingeloggt) |
| POST `/auth/login` | öffentlich, Rate-Limit | `{ username, password, method?: 'local'|'ldap'|'ad'|'auto' }` → `{ user }` |
| POST `/auth/logout` | Auth | → 204 |
| GET `/auth/me` | Auth | → `{ user: PublicUser }` (401 wenn nicht angemeldet) |
| PUT `/auth/password` | Auth (nur local) | `{ currentPassword, newPassword, newPasswordConfirm }` → 204 |
| PUT `/profile` | Auth | `{ username?, email? }` → `{ user }` (LDAP-Benutzer: nur lokal gespeicherte E-Mail) |
| GET `/settings` | Auth | → `UserSettings` |
| PUT `/settings` | Auth | `Partial<UserSettings>` → `UserSettings` |
| GET `/days?from=&to=` | Auth | → `DaySummary[]` (jeder Tag des Zeitraums, max. 400 Tage) |
| GET `/days/:date` | Auth | → `DaySummary` |
| PUT `/days/:date` | Auth | `DayInput` → `DaySummary` (Upsert; 400 Validierung, 409 Überschneidung) |
| DELETE `/days/:date` | Auth | → 204 |
| GET `/dashboard` | Auth | → `DashboardData` |
| GET `/export?mode=month&year=&month=` / `mode=year&year=` / `mode=range&from=&to=` / `mode=all` | Auth | → `.xlsx` (Content-Disposition `Arbeitszeitaufzeichnung_<…>.xlsx`) |
| POST `/import/preview` | Auth | multipart `file` (.xlsx, max 5 MB) → `ImportPreview` |
| POST `/import/commit` | Auth | `{ days: Array<{date, input}>, overwrite: boolean }` → `{ imported, skipped, errors: string[] }` |
| GET `/admin/users` | Admin | → `AdminUser[]` |
| PATCH `/admin/users/:id` | Admin | `{ active?, role? }` → `AdminUser` (nie letzten aktiven Admin entziehen, nicht sich selbst) |
| DELETE `/admin/users/:id` | Admin | → 204 (löscht Benutzer + Daten + Schlüssel; nicht sich selbst) |
| GET `/admin/system` | Admin | → `SystemSettings` |
| PUT `/admin/system` | Admin | `SystemSettings` → `SystemSettings` |
| GET `/admin/system/info` | Admin | → `SystemInfo` |
| POST `/admin/system/db-test` | Admin | → `{ ok, latencyMs, version }` |
| GET `/admin/audit-logs?limit=&offset=` | Admin | → `{ items: AuditLogEntry[], total }` |
| GET `/admin/ldap` | Admin | → `{ ldap: LdapConfigView, ad: LdapConfigView }` |
| PUT `/admin/ldap/:kind` | Admin | `LdapConfigInput` → `LdapConfigView` |
| POST `/admin/ldap/:kind/test` | Admin | `{ config?: LdapConfigInput, username?, password? }` → `LdapTestResult` |

Administratoren erhalten **keine** Endpunkte, über die sie Arbeitszeitdaten anderer Benutzer lesen können.

## 7. LDAP/AD-Modul (`app/src/server/ldap/`, Eigentümer: LDAP-Agent)

```ts
export async function getLdapConfig(kind: LdapKind): Promise<(LdapConfig & { bindPassword: string | null }) | null>;
export async function ldapAuthenticate(kind: LdapKind, username: string, password: string):
  Promise<{ username: string; email: string | null; externalId: string } | null>; // null = falsche Zugangsdaten
export async function testLdapConnection(kind: LdapKind, config: LdapConfig & { bindPassword: string | null }, creds?: { username: string; password: string }): Promise<LdapTestResult>;
export const ldapAdminRouter: Router; // gemountet unter /api/admin/ldap (hinter requireAuth + requireAdmin)
```
Nur `ldaps://` oder StartTLS – keine unverschlüsselten Verbindungen. Benutzername im Filter wird escaped (RFC 4515).

## 8. Excel (`excel/` + `app/src/server/excel/`, Eigentümer: Excel-Agent)

```ts
// app/src/server/excel/index.ts
export async function generateExport(input: ExcelExportInput): Promise<Buffer>;
export async function parseImport(file: Buffer): Promise<{ days: Array<{ date: ISODate; input: DayInput }>; warnings: string[] }>; // `exists` setzt der Router
```
Die Router liegen in `app/src/server/routes/export.ts` (`/api/export`) und `routes/import.ts` (`/api/import`), beide hinter `requireAuth`.
Python wird über `PYTHON_BIN` als Kindprozess gestartet; Daten per stdin (JSON), Ergebnis als Datei im
temporären Verzeichnis, danach gelöscht. Die Vorlage wird nie überschrieben.

## 9. Frontend (Eigentümer: Frontend-Agent)

* TanStack Router (dateibasiert; dünne Schicht `lib/router.tsx` für Link/Navigation), TanStack Query, API-Client `app/src/lib/api.ts` (fetch, `credentials: 'same-origin'`,
  CSRF-Header automatisch, Fehler → `ApiError`).
* Akzentfarbe: CSS-Variable `--accent` (+ abgeleitete Töne via `color-mix`) am `<html>`; Dark Mode über Klasse `dark`.
  Die Einstellung kommt aus `/api/settings` (pro Benutzer, verschlüsselt gespeichert); zusätzlich Cache in
  `localStorage` nur für flackerfreies Laden (keine Arbeitszeitdaten im Browser-Speicher).
* Keine Inline-Skripte (CSP).
