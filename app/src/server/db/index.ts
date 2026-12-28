/**
 * Zentrale Drizzle-Instanz (MySQL/MariaDB über mysql2).
 * Jede neue Verbindung läuft in UTC mit utf8mb4; Mehrfach-Statements sind abgeschaltet.
 */
import { drizzle } from 'drizzle-orm/mysql2';
import { createPool } from 'mysql2/promise';
import { getConfig } from '../config';
import * as schema from './schema';

const config = getConfig();

export const pool = createPool({
  host: config.DB_HOST,
  port: config.DB_PORT,
  user: config.DB_USER,
  password: config.DB_PASSWORD,
  database: config.DB_NAME,
  charset: 'utf8mb4',
  timezone: 'Z',
  multipleStatements: false, // Schutz gegen gestapelte Injection
  supportBigNumbers: true,
  bigNumberStrings: false,
  connectionLimit: 10,
  connectTimeout: 10000,
});

// Jede neue Verbindung auf UTC und utf8mb4 setzen (nur Session-Variablen).
pool.pool.on('connection', (conn) => {
  conn.query("SET time_zone = '+00:00', NAMES utf8mb4");
});

export const db = drizzle(pool, { schema, mode: 'default' });

/** Eine Transaktion bzw. die Datenbank selbst – für Funktionen, die in beidem laufen. */
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbOrTx = typeof db | Tx;

export * from './schema';

/** Anzahl betroffener Zeilen aus dem Ergebnis von update/delete (mysql2: ResultSetHeader). */
export function affectedRows(result: unknown): number {
  const r = Array.isArray(result) ? result[0] : result;
  const n = (r as { affectedRows?: number } | undefined)?.affectedRows;
  return typeof n === 'number' ? n : 0;
}

/** Prüft, ob ein Fehler eine Verletzung eines UNIQUE-Index ist (auch von Drizzle umhüllt). */
export function isDuplicateError(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 4 && e && typeof e === 'object'; i++) {
    if ((e as { code?: string }).code === 'ER_DUP_ENTRY') return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

export async function closeDb(): Promise<void> {
  await pool.end();
}
