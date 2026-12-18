/**
 * Initiales Schema (Vertrag Abschnitt 5). Alle Tabellen InnoDB / utf8mb4.
 * Persönliche Arbeitszeitdaten werden ausschließlich verschlüsselt in payload_enc gespeichert.
 */
import type { Knex } from 'knex';
import { tbl } from '../knex';

function base(t: Knex.CreateTableBuilder): void {
  t.engine('InnoDB');
  t.charset('utf8mb4');
  t.collate('utf8mb4_unicode_ci');
}

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(tbl('app_settings'), (t) => {
    base(t);
    t.tinyint('id').unsigned().primary();
    t.boolean('admin_initialized').notNullable().defaultTo(false);
    t.boolean('registration_enabled').notNullable().defaultTo(true);
    t.datetime('updated_at').notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable(tbl('roles'), (t) => {
    base(t);
    t.tinyint('id').unsigned().primary();
    t.string('name', 32).notNullable().unique();
  });

  await knex.schema.createTable(tbl('users'), (t) => {
    base(t);
    t.increments('id').primary();
    t.string('username', 64).notNullable();
    t.string('username_lower', 64).notNullable().unique();
    t.text('email_enc').nullable();
    t.specificType('email_hash', 'CHAR(64)').nullable().unique();
    t.string('password_hash', 255).nullable();
    t.tinyint('role_id').unsigned().notNullable().references('id').inTable(tbl('roles'));
    t.enum('auth_source', ['local', 'ldap', 'ad']).notNullable().defaultTo('local');
    t.specificType('external_id_hash', 'CHAR(64)').nullable().index();
    t.boolean('active').notNullable().defaultTo(true);
    t.datetime('created_at').notNullable().defaultTo(knex.fn.now());
    t.datetime('updated_at').notNullable().defaultTo(knex.fn.now());
    t.datetime('last_login_at').nullable();
  });

  await knex.schema.createTable(tbl('sessions'), (t) => {
    base(t);
    t.specificType('id', 'CHAR(64)').primary();
    t.integer('user_id').unsigned().notNullable().references('id').inTable(tbl('users')).onDelete('CASCADE');
    t.datetime('created_at').notNullable();
    t.datetime('last_seen_at').notNullable();
    t.datetime('expires_at').notNullable().index();
    t.string('ip', 45).nullable();
  });

  await knex.schema.createTable(tbl('encryption_keys'), (t) => {
    base(t);
    t.increments('id').primary();
    t.integer('user_id').unsigned().notNullable().references('id').inTable(tbl('users')).onDelete('CASCADE');
    t.integer('key_version').notNullable();
    t.text('wrapped_dek').notNullable();
    t.string('master_key_id', 32).notNullable();
    t.enum('status', ['active', 'retired']).notNullable().defaultTo('active');
    t.datetime('created_at').notNullable().defaultTo(knex.fn.now());
    t.datetime('rotated_at').nullable();
    t.unique(['user_id', 'key_version']);
  });

  await knex.schema.createTable(tbl('user_settings'), (t) => {
    base(t);
    t.integer('user_id').unsigned().primary().references('id').inTable(tbl('users')).onDelete('CASCADE');
    t.text('payload_enc', 'mediumtext').notNullable();
    t.datetime('updated_at').notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable(tbl('work_entries'), (t) => {
    base(t);
    t.specificType('id', 'CHAR(36)').primary();
    t.integer('user_id').unsigned().notNullable().references('id').inTable(tbl('users')).onDelete('CASCADE');
    t.specificType('day_key', 'CHAR(64)').notNullable();
    t.text('payload_enc').notNullable();
    t.datetime('created_at').notNullable().defaultTo(knex.fn.now());
    t.datetime('updated_at').notNullable().defaultTo(knex.fn.now());
    t.unique(['user_id', 'day_key']);
  });

  await knex.schema.createTable(tbl('work_intervals'), (t) => {
    base(t);
    t.specificType('id', 'CHAR(36)').primary();
    t.specificType('entry_id', 'CHAR(36)').notNullable().references('id').inTable(tbl('work_entries')).onDelete('CASCADE');
    t.integer('user_id').unsigned().notNullable().references('id').inTable(tbl('users')).onDelete('CASCADE');
    t.enum('kind', ['work', 'break']).notNullable();
    t.integer('position').notNullable();
    t.text('payload_enc').notNullable();
  });

  await knex.schema.createTable(tbl('absences'), (t) => {
    base(t);
    t.specificType('id', 'CHAR(36)').primary();
    t.integer('user_id').unsigned().notNullable().references('id').inTable(tbl('users')).onDelete('CASCADE');
    t.specificType('day_key', 'CHAR(64)').notNullable();
    t.text('payload_enc').notNullable();
    t.datetime('created_at').notNullable().defaultTo(knex.fn.now());
    t.datetime('updated_at').notNullable().defaultTo(knex.fn.now());
    t.unique(['user_id', 'day_key']);
  });

  await knex.schema.createTable(tbl('ldap_settings'), (t) => {
    base(t);
    t.enum('kind', ['ldap', 'ad']).primary();
    t.boolean('enabled').notNullable().defaultTo(false);
    t.text('config_json').notNullable();
    t.text('bind_password_enc').nullable();
    t.datetime('updated_at').notNullable().defaultTo(knex.fn.now());
    t.integer('updated_by').unsigned().nullable();
  });

  await knex.schema.createTable(tbl('audit_logs'), (t) => {
    base(t);
    t.bigIncrements('id').primary();
    t.integer('actor_user_id').unsigned().nullable().index();
    t.string('action', 64).notNullable();
    t.string('target_type', 32).nullable();
    t.string('target_id', 64).nullable();
    t.string('ip', 45).nullable();
    t.text('details').nullable();
    t.datetime('created_at').notNullable().defaultTo(knex.fn.now()).index();
  });

  // Seed
  await knex(tbl('roles')).insert([
    { id: 1, name: 'admin' },
    { id: 2, name: 'user' },
  ]);
  await knex(tbl('app_settings')).insert({ id: 1, admin_initialized: false, registration_enabled: true, updated_at: new Date() });
}

export async function down(knex: Knex): Promise<void> {
  // Nur eigene Tabellen, in umgekehrter Abhängigkeitsreihenfolge
  for (const name of [
    'audit_logs', 'ldap_settings', 'absences', 'work_intervals', 'work_entries', 'user_settings',
    'encryption_keys', 'sessions', 'users', 'roles', 'app_settings',
  ]) {
    await knex.schema.dropTableIfExists(tbl(name));
  }
}
