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

function hasErrorCode(err: unknown, code: string | number): boolean {
  let e: unknown = err;
  for (let i = 0; i < 4 && e && typeof e === 'object'; i++) {
    const { code: c, errno } = e as { code?: string; errno?: number };
    if (c === code || errno === code) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** Prüft, ob ein Fehler eine Verletzung eines UNIQUE-Index ist (auch von Drizzle umhüllt). */
export const isDuplicateError = (err: unknown): boolean => hasErrorCode(err, 'ER_DUP_ENTRY');

/** Löschen abgelehnt, weil noch Zeilen über einen Fremdschlüssel darauf verweisen. */
export const isReferencedError = (err: unknown): boolean => hasErrorCode(err, 'ER_ROW_IS_REFERENCED_2');

const DEADLOCK_RETRIES = 10;
/** Server mit binlog_format=STATEMENT lehnen Schreiben unter READ COMMITTED ab. */
const ERR_BINLOG_STATEMENT = 1665;
let readCommitted = true;

/**
 * Transaktion für Schreibzugriffe, die viele Benutzer gleichzeitig ausführen. READ COMMITTED vermeidet die
 * Lückensperren von InnoDB, durch die sich Einfügungen verschiedener Benutzer gegenseitig blockieren (Deadlock).
 * Bricht die Datenbank trotzdem wegen eines Deadlocks ab, ist alles zurückgerollt und wird wiederholt –
 * Datenbanken mit binlog_format=STATEMENT erlauben kein READ COMMITTED; dort gilt die Standardisolation mit Wiederholung.
 * `fn` darf daher außer Datenbankzugriffen über `trx` nichts verändern.
 */
export async function writeTransaction<T>(fn: (trx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(fn, readCommitted ? { isolationLevel: 'read committed' } : undefined);
    } catch (err) {
      if (hasErrorCode(err, ERR_BINLOG_STATEMENT) && attempt <= DEADLOCK_RETRIES) {
        readCommitted = false;
        continue;
      }
      if (attempt > DEADLOCK_RETRIES || !hasErrorCode(err, 'ER_LOCK_DEADLOCK')) throw err;
      await new Promise((r) => setTimeout(r, Math.random() * 25 * attempt));
    }
  }
}

export async function closeDb(): Promise<void> {
  await pool.end();
}
