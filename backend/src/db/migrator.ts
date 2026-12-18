/** Migrationen ausführen (vom Server beim Start, von Tests und vom CLI migrate.ts). */
import type { Knex } from 'knex';
import { db, tbl } from './knex';
import { migrations, type MigrationModule } from './migrations/index';

class ProgrammaticMigrationSource implements Knex.MigrationSource<{ name: string; module: MigrationModule }> {
  async getMigrations() {
    return migrations;
  }
  getMigrationName(m: { name: string }) {
    return m.name;
  }
  async getMigration(m: { module: MigrationModule }) {
    return m.module;
  }
}

export function migrationConfig(): Knex.MigratorConfig {
  return {
    migrationSource: new ProgrammaticMigrationSource(),
    tableName: tbl('knex_migrations'),
  };
}

/** Führt alle ausstehenden Migrationen aus. Liefert die Namen der ausgeführten Migrationen. */
export async function runMigrations(): Promise<string[]> {
  const [, log] = (await db.migrate.latest(migrationConfig())) as [number, string[]];
  return log;
}

/** Rollt den letzten Migrations-Batch zurück (nur eigene Tabellen). */
export async function rollbackMigrations(all = false): Promise<string[]> {
  const [, log] = (await db.migrate.rollback(migrationConfig(), all)) as [number, string[]];
  return log;
}

/** Migrationsstatus: [erledigt, ausstehend] */
export async function migrationStatus(): Promise<{ completed: string[]; pending: string[] }> {
  const [completed, pending] = (await db.migrate.list(migrationConfig())) as [Array<{ name: string } | string>, Array<{ name: string } | string>];
  const name = (x: { name: string } | string) => (typeof x === 'string' ? x : x.name);
  return { completed: completed.map(name), pending: pending.map(name) };
}
