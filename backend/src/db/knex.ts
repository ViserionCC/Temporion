/**
 * Zentrale knex-Instanz (MySQL/MariaDB über mysql2).
 * Alle Tabellennamen werden über tbl() mit DB_TABLE_PREFIX versehen.
 */
import knexFactory, { type Knex } from 'knex';
import { getConfig } from '../config';

const config = getConfig();

export const db: Knex = knexFactory({
  client: 'mysql2',
  connection: {
    host: config.DB_HOST,
    port: config.DB_PORT,
    user: config.DB_USER,
    password: config.DB_PASSWORD,
    database: config.DB_NAME,
    charset: 'utf8mb4',
    timezone: 'Z',
    // Keine Mehrfach-Statements (Schutz gegen gestapelte Injection)
    multipleStatements: false,
    supportBigNumbers: true,
    bigNumberStrings: false,
  },
  pool: {
    min: 0,
    max: 10,
    // Jede neue Verbindung auf UTC und utf8mb4 setzen
    afterCreate: (conn: { query: (sql: string, cb: (err: Error | null) => void) => void }, done: (err: Error | null, conn: unknown) => void) => {
      conn.query("SET time_zone = '+00:00', NAMES utf8mb4", (err) => done(err, conn));
    },
  },
  acquireConnectionTimeout: 10000,
});

/** Tabellenname inkl. Präfix (DB_TABLE_PREFIX). */
export function tbl(name: string): string {
  return `${config.DB_TABLE_PREFIX}${name}`;
}

/** Prüft, ob ein Fehler eine Verletzung eines UNIQUE-Index ist. */
export function isDuplicateError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'ER_DUP_ENTRY';
}

export async function closeDb(): Promise<void> {
  await db.destroy();
}
