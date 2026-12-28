# Oberfläche (`app/src`)

React 19 + TypeScript, TanStack Router (dateibasiert, `src/routes`), Tailwind CSS v4, Radix UI (shadcn-Stil),
TanStack Query, Recharts, sonner, react-hook-form + zod. Berechnungen und Typen kommen aus `@azb/shared`.

```bash
npm run dev                          # Vite mit Hot Reload auf :5173 (Oberfläche + API)
cd app && npx vitest run --project ui   # Komponententests (jsdom)
```

## Aufbau

```
src/routes/        __root (HTML-Hülle, Provider), _public/ (login, register), _app/ (geschützte Seiten), api.$.ts (REST-API)
src/pages/         Seiten (Dashboard, Erfassen, Kalender, Monat, Export, Einstellungen, Administration)
src/components/    ui/ (Bausteine), layout/ (Shell, Sidebar), guards.tsx (Zugriffsschutz)
src/lib/router.tsx dünne Schicht über TanStack Router: Link, NavLink, useNavigate, useSearchParams, Navigate
src/lib/api.ts     fetch-Client (CSRF automatisch, Fehler → ApiError)
```

* **Kein SSR:** `defaultSsr: false` (`src/start.ts`). Der Server liefert nur die HTML-Hülle, Daten kommen per API.
* **Query-Parameter** bleiben Strings (`?jahr=2026&monat=3`), siehe `parseSearch` in `src/router.tsx`.
* **Anmeldung:** `RequireAuth` merkt sich die gewünschte Adresse (`state.from`) und leitet nach dem Login dorthin zurück.
* **Design:** Akzentfarbe, Name und Logo legt der Administrator fest; Hell/Dunkel/System pro Benutzer.
