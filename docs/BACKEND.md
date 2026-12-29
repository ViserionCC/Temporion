# Server (`app/src/server`)

Hono-REST-API unter `/api`, Drizzle ORM auf MySQL/MariaDB (mysql2), eingebettet in TanStack Start (Nitro).
Verbindlicher Vertrag der Schnittstellen: `docs/ARCHITECTURE.md`.

## Module

| Pfad | Inhalt |
|---|---|
| `app.ts` | `createApp()`: Kontext (Client-IP), Header, Body-Limit, Rate-Limit, CSRF, Router, Fehlerbehandlung |
| `startup.ts` | einmaliger Start: Konfiguration/Krypto prüfen, Migrationen, Session-Bereinigung; Nitro-Plugin ruft es auf |
| `db/schema.ts` | Drizzle-Tabellen (Präfix `DB_TABLE_PREFIX` automatisch), `db/index.ts` Verbindung (UTC, utf8mb4) |
| `db/migrations.ts`, `db/migrate.ts` | SQL-Migrationen und Läufer mit Lock; Ledger `${prefix}knex_migrations` |
| `crypto/` | Envelope-Verschlüsselung, Schlüsselrotation (siehe `docs/SECURITY.md`) |
| `security/`, `auth/`, `ldap/`, `excel/`, `services/`, `routes/`, `middleware/`, `http/` | wie in `docs/ARCHITECTURE.md` |

## Befehle (im Projektroot)

```bash
npm run dev                 # Vite-Entwicklungsserver, Oberfläche + API auf :5173 (APP_ORIGIN entsprechend setzen)
npm run build               # Start-Build (.output/server) und Werkzeuge (.output/cli)
npm start                   # node app/.output/server/index.mjs (führt Migrationen automatisch aus)
npm run migrate             # Migrationen manuell ausführen
npm run rotate-master-key   # Master-Key-Rotation
```

## Migrationen

Neue Migration: Eintrag am Ende von `db/migrations.ts` (fortlaufende Nummer, SQL mit `{p}` als Präfix-Platzhalter) und das
Drizzle-Schema in `db/schema.ts` anpassen. Migrationen sind additiv; fremde Tabellen werden nie angefasst. Zum Testen läuft
`runMigrations({ upTo: '003_branding' })` bis zu einem Stand, `tests/migrations.test.ts` deckt frisch, vollständig und
einen Zwischenstand ab.

## Tests

```bash
cd app && npx vitest run --project server    # Integrationstests gegen die echte Datenbank (nur Tabellen test_*)
```

Alle Läufe teilen sich dieselben `test_`-Tabellen, daher nie zwei Testläufe gleichzeitig starten.
