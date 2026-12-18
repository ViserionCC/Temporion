/** Serverstart: Konfiguration/Krypto prüfen, Migrationen ausführen, HTTP-Server starten. */
import { getConfig } from './config';
import { logger, describeError } from './logger';
import { initCrypto } from './crypto/index';
import { runMigrations } from './db/migrator';
import { db } from './db/knex';
import { createApp } from './app';
import { purgeExpiredSessions } from './auth/sessions';
import { warmUpAuth } from './auth/service';

async function main(): Promise<void> {
  const config = getConfig();
  initCrypto();

  const applied = await runMigrations();
  if (applied.length) logger.info({ migrations: applied }, 'Datenbankmigrationen ausgeführt');

  warmUpAuth();
  const app = createApp();
  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT, env: config.NODE_ENV }, 'Server gestartet');
  });

  const purge = setInterval(() => {
    purgeExpiredSessions().catch((err) => logger.warn({ err: describeError(err) }, 'Session-Bereinigung fehlgeschlagen'));
  }, 15 * 60 * 1000);
  purge.unref();

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Server wird beendet …');
    clearInterval(purge);
    const force = setTimeout(() => {
      logger.error('Beenden dauert zu lange – erzwungener Abbruch');
      process.exit(1);
    }, 10_000);
    force.unref();
    server.close(() => {
      db.destroy()
        .catch(() => undefined)
        .finally(() => {
          logger.info('Server beendet');
          process.exit(0);
        });
    });
    server.closeIdleConnections?.();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  // Keine Zugangsdaten loggen – nur Meldung
  logger.fatal({ err: describeError(err) }, 'Serverstart fehlgeschlagen');
  void db.destroy().catch(() => undefined);
  process.exitCode = 1;
});
