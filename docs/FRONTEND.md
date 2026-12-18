# Frontend

React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + Radix UI (Unified-Paket `radix-ui`), TanStack Query,
React Router (`react-router`), Recharts, sonner, react-hook-form + zod. Berechnungen und Typen kommen
ausschließlich aus `@azb/shared`.

```
npm run dev -w frontend         # Vite :5173, Proxy /api → http://localhost:3001
npm run build -w frontend       # tsc -b && vite build → frontend/dist (vom Backend ausgeliefert)
cd frontend && npx vitest run   # Tests (jsdom)
```

## Struktur

```
frontend/
├── index.html               lang="de", nur externe Skripte (CSP script-src 'self')
├── public/theme-init.js     setzt Theme/Akzent aus localStorage vor dem ersten Rendern (kein Flackern)
├── vite.config.ts           React, Tailwind-Plugin, Alias @ → src, Dev-Proxy, Vitest (jsdom)
└── src/
    ├── main.tsx, App.tsx    Provider-Baum + Routen (Seiten außer Login/Register/Erfassen lazy geladen)
    ├── index.css            Design-Tokens (Light/Dark), Akzent-Ableitungen, @theme inline
    ├── lib/
    │   ├── api.ts           fetch-Wrapper: CSRF, ApiError, 401-Handler, Download (Content-Disposition)
    │   ├── theme.ts         applyAccent / applyTheme / Start-Cache
    │   ├── color.ts         WCAG-Kontrast, accentForeground, HEX-Normalisierung
    │   ├── time.ts          normalizeTime, normalizeDate, parseDuration
    │   ├── status.ts        Tagesstatus → Badge/Kalenderfarbe
    │   ├── validation.ts    zod-Schemas (Benutzername, E-Mail, Passwort) – Vorprüfung, Backend ist maßgeblich
    │   └── queryClient.ts, utils.ts
    ├── providers/           ThemeProvider (Theme + Akzent), AuthProvider (status/me/login/register/logout)
    ├── hooks/               TanStack-Query-Hooks: useSettings, useDays, useDashboard, useImportExport,
    │                        useAdmin, useMonthParam (?jahr=&monat=)
    ├── components/
    │   ├── ui/              eigene Komponentenbibliothek (shadcn-Stil, siehe unten)
    │   ├── layout/          AppShell (Sidebar, mobiles Menü, Kopfzeile), UserMenu, ThemeToggle
    │   ├── guards.tsx       RequireAuth, RequireAdmin, PublicOnly
    │   └── ErrorBoundary, MonthNav, StatTile, FullScreenLoader, ServerUnavailable
    └── pages/               Login, Register, Dashboard, Entry (/erfassen/:date?), Calendar, Month,
                             Export (inkl. Import), settings/*, admin/*, NotFound
```

## Routen

| Pfad | Seite | Schutz |
|---|---|---|
| `/login`, `/register` | Anmeldung (lokal/LDAP/AD je nach `AuthStatus`), Registrierung / Ersteinrichtung | nur ohne Sitzung |
| `/` | Dashboard (`GET /api/dashboard`) | Auth |
| `/erfassen/:date?` | Eingabemaske mit Live-Berechnung (`computeDay`, `validateDayInput`, `targetForDate`) | Auth |
| `/kalender`, `/monat` | Monatskalender bzw. Tabelle (`GET /api/days?from&to`) | Auth |
| `/export` | Excel-Export + Import (Vorschau/Übernahme) | Auth |
| `/einstellungen?tab=…` | Profil, Passwort, Darstellung, Arbeitszeit | Auth |
| `/admin?tab=…` | Benutzer, System, LDAP, Active Directory, Audit-Log | Auth + Rolle admin (Backend prüft zusätzlich) |
| `*` | 404 | – |

Ohne Sitzung leitet `RequireAuth` zu `/login` (bei `setupRequired` zu `/register`) und merkt sich die
Zielseite. Ein 401 bei beliebigen Anfragen setzt den Benutzer zurück (→ Anmeldung).

## API-Client (`src/lib/api.ts`)

* `credentials: 'same-origin'`, JSON in/out, `204 → undefined`.
* CSRF: vor dem ersten POST/PUT/PATCH/DELETE `GET /api/auth/csrf`, Token nur im Speicher, Header
  `X-CSRF-Token`. Bei `403 CSRF_INVALID` wird das Token **einmal** neu geholt und der Request wiederholt.
* Fehler → `ApiError { status, code, message, details }`, `detailMessages` liest `details` (Liste, `{ issues }`).
  Netzwerkfehler → `NETWORK_ERROR` mit deutscher Meldung.
* `FormData` (Import) wird ohne Content-Type gesendet (Browser setzt multipart-Boundary).
* `apiDownload` liefert Blob + Dateiname aus `Content-Disposition` (`filename*` UTF-8 und `filename`, bereinigt).
* LDAP/AD: leeres Bind-Passwort-Feld ⇒ Feld `bindPassword` wird **weggelassen** (unverändert);
  `''` wird nur gesendet, wenn „Gespeichertes Passwort löschen“ angehakt ist.

## Designsystem

* Neutral (zinc), minimalistisch, SaaS-Stil; Schrift Inter (falls installiert) bzw. System-Schrift,
  `tabular-nums` für alle Zeiten/Zahlen; dezente Schatten, Radien 0,5–0,875 rem; keine unnötigen Animationen,
  `prefers-reduced-motion` wird respektiert.
* Tokens als CSS-Variablen in `index.css` (`--background`, `--surface`, `--surface-raised`, `--muted`, `--border`,
  `--foreground`, `--muted-foreground`, Status `--success/--danger/--warning/--info` + `-soft`,
  Abwesenheiten `--vacation/--sick/--holiday`) – je ein Satz für Light (`:root`) und Dark (`.dark`).
  Über `@theme inline` als Tailwind-Farben verfügbar (`bg-surface`, `text-muted-foreground`, `bg-accent` …).
* Dark Mode: `@custom-variant dark (&:where(.dark, .dark *))`, Klasse `dark` am `<html>`.
* Komponenten (`src/components/ui/`): Button (cva-Varianten), Input/Textarea, Label/Field, Card, Badge, Alert,
  Select, Switch, Tabs, Dialog, ConfirmDialog (optional mit Texteingabe zur Bestätigung), DropdownMenu, Tooltip,
  Table, Skeleton, EmptyState, Segmented, Checkbox, PageHeader, **TimeInput** (HH:MM 24 h; „8“ → 08:00,
  „830“ → 08:30; ↑/↓ ±5 Min., Umschalt ±1 Std.), **DateInput** (TT.MM.JJJJ, intern ISO; „1.2.“, „1.2.26“,
  „01022026“; ↑/↓ ±1 Tag; Kalender-Popover), DurationInput (H:MM, optional mit Vorzeichen), MiniCalendar.

## Akzentfarben-Mechanik

1. Quelle der Wahrheit ist `UserSettings.accentColor` / `theme` (`/api/settings`, pro Benutzer verschlüsselt).
   `SettingsSync` in der AppShell überträgt geladene Werte in den `ThemeProvider`.
2. `applyAccent(hex)` setzt am `<html>` per CSSOM `--accent` sowie `--accent-fg`. `--accent-fg` wird in JS
   aus der Farbe berechnet (WCAG-Kontrast: Weiß, solange ≥ 3:1 bzw. besser als Schwarz, sonst `#09090b`).
3. Alle weiteren Töne leitet CSS per `color-mix(in oklab, …)` ab – getrennt für Light/Dark:
   `--accent-strong` (Hover), `--accent-soft`/`--accent-softer` (Flächen, aktive Navigation, ausgewählte Tage),
   `--accent-border`, `--accent-text` (lesbarer Text in Akzentfarbe), `--accent-ring` (Fokus-Ringe).
4. Verwendet für Buttons, aktive Navigation, Fokus-Ringe, Switches, Checkboxen (`accent-color`), Badges,
   heutigen/ausgewählten Kalendertag, Diagramme (Recharts erhält den HEX-Wert aus dem Theme-Kontext).
5. `localStorage` (`azb.theme`, `azb.accent`) dient nur als Start-Cache für `public/theme-init.js`;
   es werden keine Arbeitszeitdaten, Tokens oder Passwörter im Browser gespeichert.
6. Einstellungen → Darstellung: Presets (`ACCENT_PRESETS`), HEX-Eingabe und Farbwähler wirken sofort als
   Vorschau; ohne „Speichern“ wird beim Verlassen des Tabs der gespeicherte Wert wiederhergestellt.
   Der Theme-Umschalter in der Kopfzeile speichert direkt (`PUT /api/settings { theme }`).

## Tests

`src/**/*.test.ts(x)`: TimeInput/DateInput + Parser, Live-Berechnung der Eingabemaske (inkl. Standardzeiten,
Pausendauer, Mitternacht, Validierung, PUT-Body), Akzent-/Theme-Anwendung (CSS-Variablen, `.dark`, Cache),
Route-Guards (Admin, Anmeldung, Ersteinrichtung), API-Client (CSRF-Holen/Wiederholen, Fehler, 401, FormData,
Content-Disposition), LDAP-Formular (Bind-Passwort weglassen/löschen).
