/**
 * CLI: npm run migrate -w backend [-- latest|rollback|rollback-all|status]
 * Standard: latest.
 */
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { db } from './knex';
import { migrationStatus, rollbackMigrations, runMigrations } from './migrator';

export { runMigrations, rollbackMigrations, migrationStatus } from './migrator';

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? 'latest';
  try {
    if (cmd === 'latest') {
      const log = await runMigrations();
      console.log(log.length ? `Migrationen ausgeführt: ${log.join(', ')}` : 'Datenbank ist bereits aktuell.');
    } else if (cmd === 'rollback' || cmd === 'rollback-all') {
      const log = await rollbackMigrations(cmd === 'rollback-all');
      console.log(log.length ? `Zurückgerollt: ${log.join(', ')}` : 'Nichts zurückzurollen.');
    } else if (cmd === 'status') {
      const s = await migrationStatus();
      console.log(`Erledigt: ${s.completed.join(', ') || '–'}`);
      console.log(`Ausstehend: ${s.pending.join(', ') || '–'}`);
    } else {
      console.error(`Unbekannter Befehl "${cmd}". Erlaubt: latest, rollback, rollback-all, status`);
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('Migration fehlgeschlagen:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) void main();
