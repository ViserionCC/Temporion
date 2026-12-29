/**
 * Serverstart (einmal pro Prozess, idempotent): Konfiguration/Krypto prüfen, Migrationen ausführen,
 * Aufräum-Timer starten. Wird vom Nitro-Plugin eifrig und von der API-Route lazy aufgerufen.
 */
import { getConfig } from './config';
import { logger, describeError } from './logger';
import { initCrypto } from './crypto/index';
import { closeDb } from './db';
import { runMigrations } from './db/migrate';
import { purgeExpiredSessions } from './auth/sessions';
import { warmUpAuth } from './auth/service';

let started: Promise<void> | null = null;
let purgeTimer: ReturnType<typeof setInterval> | null = null;

export function ensureStarted(): Promise<void> {
  if (!started) {
    started = (async () => {
      const config = getConfig();
      initCrypto();
      const applied = await runMigrations();
      if (applied.length) logger.info({ migrations: applied }, 'Datenbankmigrationen ausgeführt');
      warmUpAuth();
      purgeTimer = setInterval(() => {
        purgeExpiredSessions().catch((err) => logger.warn({ err: describeError(err) }, 'Session-Bereinigung fehlgeschlagen'));
      }, 15 * 60 * 1000);
      purgeTimer.unref();
      logger.info({ port: config.PORT, env: config.NODE_ENV }, 'Anwendung bereit');
    })().catch((err) => {
      started = null; // beim nächsten Request erneut versuchen (z. B. Datenbank noch nicht bereit)
      logger.error({ err: describeError(err) }, 'Start fehlgeschlagen');
      throw err;
    });
  }
  return started;
}

export async function shutdown(): Promise<void> {
  if (purgeTimer) clearInterval(purgeTimer);
  await closeDb().catch(() => undefined);
}
