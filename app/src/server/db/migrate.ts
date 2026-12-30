/**
 * Migrationsläufer. Ledger: "<prefix>knex_migrations" (Format der früheren knex-Installation, damit
 * bestehende Datenbanken nahtlos weiterlaufen). Ein benannter Datenbank-Lock verhindert parallele Läufe.
 */
import { getConfig } from '../config';
import { pool } from './index';
import { migrations } from './migrations';

const prefix = () => getConfig().DB_TABLE_PREFIX;
const ledger = () => `${prefix()}knex_migrations`;
const lockName = () => `azb_migrate_${getConfig().DB_NAME}_${prefix()}`;

async function ensureLedger(): Promise<void> {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS \`${ledger()}\` (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NULL,
      batch INT NULL,
      migration_time TIMESTAMP NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  );
}

async function appliedNames(): Promise<string[]> {
  const [rows] = await pool.query(`SELECT name FROM \`${ledger()}\` ORDER BY id`);
  return (rows as Array<{ name: string }>).map((r) => r.name);
}

export async function migrationStatus(): Promise<{ completed: string[]; pending: string[] }> {
  await ensureLedger();
  const done = new Set(await appliedNames());
  return {
    completed: migrations.filter((m) => done.has(m.name)).map((m) => m.name),
    pending: migrations.filter((m) => !done.has(m.name)).map((m) => m.name),
  };
}

/** Führt alle ausstehenden Migrationen aus (optional nur bis einschließlich `upTo`, für Tests); liefert deren Namen. */
export async function runMigrations(opts: { upTo?: string } = {}): Promise<string[]> {
  await ensureLedger();
  // Ein Lock gilt pro Verbindung – deshalb eine feste Verbindung für den ganzen Lauf.
  const conn = await pool.getConnection();
  try {
    const [lockRes] = await conn.query('SELECT GET_LOCK(?, 30) AS ok', [lockName()]);
    if ((lockRes as Array<{ ok: number }>)[0]?.ok !== 1) throw new Error('Migrations-Lock nicht erhalten (läuft bereits eine Migration?).');
    try {
      const done = new Set(await appliedNames());
      const [b] = await conn.query(`SELECT COALESCE(MAX(batch), 0) + 1 AS next FROM \`${ledger()}\``);
      const batch = Number((b as Array<{ next: number }>)[0]?.next ?? 1);
      const ran: string[] = [];
      for (const m of migrations) {
        if (done.has(m.name)) {
          if (m.name === opts.upTo) break;
          continue;
        }
        for (const statement of m.statements) await conn.query(statement.replaceAll('{p}', prefix()));
        await conn.query(`INSERT INTO \`${ledger()}\` (name, batch, migration_time) VALUES (?, ?, UTC_TIMESTAMP())`, [m.name, batch]);
        ran.push(m.name);
        if (m.name === opts.upTo) break;
      }
      return ran;
    } finally {
      await conn.query('SELECT RELEASE_LOCK(?)', [lockName()]);
    }
  } finally {
    conn.release();
  }
}

/** Entfernt alle Tabellen dieser App (nur mit Präfix; für Tests). */
export async function dropAppTables(): Promise<void> {
  const p = prefix();
  if (!p) throw new Error('dropAppTables ist nur mit DB_TABLE_PREFIX erlaubt.');
  await pool.query('SET FOREIGN_KEY_CHECKS = 0');
  try {
    const names = [
      'audit_logs', 'ldap_settings', 'absences', 'work_intervals', 'work_entries', 'user_settings', 'encryption_keys',
      'sessions', 'org_templates', 'export_templates', 'branding', 'users', 'organizations', 'roles', 'app_settings', 'knex_migrations', 'knex_migrations_lock',
    ];
    for (const n of names) await pool.query(`DROP TABLE IF EXISTS \`${p}${n}\``);
  } finally {
    await pool.query('SET FOREIGN_KEY_CHECKS = 1');
  }
}

