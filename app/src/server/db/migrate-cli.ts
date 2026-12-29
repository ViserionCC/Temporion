/** CLI: `npm run migrate` – führt ausstehende Migrationen aus. */
import { loadInfisicalOrExit } from '../infisical';

await loadInfisicalOrExit();
// Erst danach laden: diese Module lesen beim Import die Konfiguration
const { closeDb } = await import('./index');
const { runMigrations } = await import('./migrate');

await runMigrations()
  .then((ran) => console.log(ran.length ? `Migriert: ${ran.join(', ')}` : 'Datenbank ist bereits aktuell.'))
  .catch((err: unknown) => {
    console.error('Migration fehlgeschlagen:', (err as Error).message);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
