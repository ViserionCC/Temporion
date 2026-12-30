/**
 * Migrationen: frische Datenbank, vollständig migrierte Datenbank (idempotent) und eine Datenbank,
 * die bei 003 stehen geblieben ist (Update einer älteren Installation). Nur Tabellen mit Präfix test_.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, pool, tbl } from '../src/server/db';
import { dropAppTables, migrationStatus, runMigrations } from '../src/server/db/migrate';
import { migrations } from '../src/server/db/migrations';
import { rawSql } from './rawdb';

afterAll(async () => {
  await dropAppTables();
  await runMigrations();
  await closeDb();
});

const tables = async () =>
  (await rawSql("SELECT TABLE_NAME AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'test\\_%'")).map((r) => String(r.n));
const columns = async (table: string) =>
  (await rawSql('SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [table])).map((r) => String(r.c));

beforeEach(async () => {
  expect(tbl('users')).toBe('test_users'); // nie Produktivtabellen
  await dropAppTables();
});

describe('Migrationen', () => {
  it('frische Datenbank: alle Migrationen laufen, Tabellen und Standarddaten sind da', async () => {
    const ran = await runMigrations();
    expect(ran).toEqual(migrations.map((m) => m.name));
    const t = await tables();
    for (const n of ['users', 'roles', 'sessions', 'encryption_keys', 'user_settings', 'work_entries', 'work_intervals', 'absences', 'ldap_settings', 'audit_logs', 'app_settings', 'branding', 'org_templates', 'organizations']) {
      expect(t, n).toContain(`test_${n}`);
    }
    expect((await rawSql(`SELECT name FROM \`${tbl('roles')}\` ORDER BY id`)).map((r) => r.name)).toEqual(['admin', 'user', 'org_admin']);
    expect((await migrationStatus()).pending).toEqual([]);
  });

  it('vollständig migriert: erneuter Lauf ändert nichts', async () => {
    await runMigrations();
    expect(await runMigrations()).toEqual([]);
    expect((await migrationStatus()).completed).toHaveLength(migrations.length);
  });

  it('Stand 003: Update führt nur 004–007 aus und behält vorhandene Daten', async () => {
    const first = await runMigrations({ upTo: '003_branding' });
    expect(first).toEqual(['001_initial', '002_export_templates', '003_branding']);
    expect(await tables()).not.toContain('test_org_templates');
    await pool.query(`INSERT INTO \`${tbl('app_settings')}\` (id) VALUES (1) ON DUPLICATE KEY UPDATE id = id`);

    const rest = await runMigrations();
    expect(rest).toEqual(['004_features', '005_app_name', '006_org_templates', '007_organizations']);
    expect(await tables()).toContain('test_org_templates');
    expect(await columns(tbl('branding'))).toContain('app_name');
    expect((await rawSql(`SELECT COUNT(*) AS n FROM \`${tbl('app_settings')}\``))[0]?.n).toBe(1);
  });

  it('Stand 006: vorhandene Benutzer und Vorlagen bleiben, ohne Unternehmen (= gemeinsam)', async () => {
    await runMigrations({ upTo: '006_org_templates' });
    await pool.query(`INSERT INTO \`${tbl('users')}\` (username, username_lower, role_id) VALUES ('Alt', 'alt', 1)`);
    await pool.query(`INSERT INTO \`${tbl('org_templates')}\` (id, payload_enc, file_enc) VALUES ('x', 'p', 'f')`);
    expect(await runMigrations()).toEqual(['007_organizations']);
    expect(await rawSql(`SELECT username, role_id, organization_id FROM \`${tbl('users')}\``)).toEqual([{ username: 'Alt', role_id: 1, organization_id: null }]);
    expect(await rawSql(`SELECT payload_enc, organization_id FROM \`${tbl('org_templates')}\``)).toEqual([{ payload_enc: 'p', organization_id: null }]);
  });

  it('Ledger im knex-Format (name, batch, migration_time)', async () => {
    await runMigrations();
    const rows = await rawSql(`SELECT name, batch FROM \`${tbl('knex_migrations')}\` ORDER BY id`);
    expect(rows.map((r) => r.name)).toEqual(migrations.map((m) => m.name));
    expect(rows.every((r) => Number(r.batch) >= 1)).toBe(true);
  });

  it('fremde Tabellen bleiben unberührt (nur eigene Präfix-Tabellen werden gelöscht)', async () => {
    await pool.query('CREATE TABLE IF NOT EXISTS other_app_keepme (id INT PRIMARY KEY)');
    try {
      await runMigrations();
      await dropAppTables();
      expect((await rawSql("SHOW TABLES LIKE 'other_app_keepme'")).length).toBe(1);
    } finally {
      await pool.query('DROP TABLE IF EXISTS other_app_keepme');
    }
  });
});
