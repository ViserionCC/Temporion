/** CLI: `npm run migrate` – führt ausstehende Migrationen aus. */
import { closeDb } from './index';
import { runMigrations } from './migrate';

runMigrations()
  .then((ran) => console.log(ran.length ? `Migriert: ${ran.join(', ')}` : 'Datenbank ist bereits aktuell.'))
  .catch((err: unknown) => {
    console.error('Migration fehlgeschlagen:', (err as Error).message);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
