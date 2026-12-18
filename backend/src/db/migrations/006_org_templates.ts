/**
 * Excel-Vorlagen der Organisation (vom Administrator verwaltet, für alle Benutzer wählbar).
 * Datei und Zuordnung liegen verschlüsselt unter dem Systemschlüssel (nicht unter einem Benutzerschlüssel).
 * Die frühere Tabelle export_templates (pro Benutzer) bleibt unangetastet, wird aber nicht mehr verwendet.
 */
import type { Knex } from 'knex';
import { tbl } from '../knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(tbl('org_templates'), (t) => {
    t.engine('InnoDB');
    t.charset('utf8mb4');
    t.collate('utf8mb4_unicode_ci');
    t.string('id', 36).primary();
    t.text('payload_enc', 'mediumtext').notNullable(); // { name, mapping }
    t.text('file_enc', 'longtext').notNullable(); // base64 der xlsx
    t.integer('created_by').unsigned().nullable().references('id').inTable(tbl('users')).onDelete('SET NULL');
    t.datetime('created_at').notNullable().defaultTo(knex.fn.now());
    t.datetime('updated_at').notNullable().defaultTo(knex.fn.now());
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(tbl('org_templates'));
}
