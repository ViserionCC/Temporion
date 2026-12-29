/**
 * Sperre für die gemeinsamen test_-Tabellen (QA-Befund B-1): Jeder Lauf droppt und migriert sie neu.
 * Ein zweiter Lauf auf derselben Datenbank wartet daher, bis der erste fertig ist (GET_LOCK).
 * Bricht ein Lauf ab, gibt die Datenbank die Sperre mit dem Ende der Verbindung selbst frei.
 */
import './setup-env';
import { createConnection, type Connection, type RowDataPacket } from 'mysql2/promise';

const LOCK_TIMEOUT_S = 600;

export default async function setup(): Promise<(() => Promise<void>) | void> {
  const { getConfig } = await import('../src/server/config');
  const c = getConfig();
  let conn: Connection;
  try {
    conn = await createConnection({
      host: c.DB_HOST, port: c.DB_PORT, user: c.DB_USER, password: c.DB_PASSWORD, database: c.DB_NAME,
      connectTimeout: 10000, enableKeepAlive: true,
    });
  } catch {
    // Ohne Datenbank gibt es nichts zu schützen; die DB-Tests melden das selbst.
    return;
  }
  const name = `azb_test:${c.DB_NAME}`.slice(0, 64);
  const lock = async (seconds: number) => {
    const [rows] = await conn.query<RowDataPacket[]>('SELECT GET_LOCK(?, ?) AS ok', [name, seconds]);
    return rows[0]?.ok === 1;
  };
  if (!(await lock(0))) {
    console.log('Ein anderer Testlauf nutzt die test_-Tabellen – warte auf dessen Ende …');
    if (!(await lock(LOCK_TIMEOUT_S))) {
      await conn.end();
      throw new Error(`Test-Datenbank nach ${LOCK_TIMEOUT_S} s noch durch einen anderen Testlauf gesperrt.`);
    }
  }
  return () => conn.end();
}
