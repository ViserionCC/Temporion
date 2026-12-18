/**
 * Eigene Excel-Vorlagen der Benutzer. Datei und Zuordnung liegen ausschließlich verschlüsselt (AES-256-GCM, DEK des Benutzers).
 */
import type { Knex } from 'knex';
import { tbl } from '../knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(tbl('export_templates'), (t) => {
    t.engine('InnoDB');
    t.charset('utf8mb4');
    t.collate('utf8mb4_unicode_ci');
    t.string('id', 36).primary();
    t.integer('user_id').unsigned().notNullable().references('id').inTable(tbl('users')).onDelete('CASCADE');
    t.text('payload_enc', 'mediumtext').notNullable(); // { name, mapping }
    t.text('file_enc', 'longtext').notNullable(); // base64 der xlsx
    t.datetime('created_at').notNullable().defaultTo(knex.fn.now());
    t.datetime('updated_at').notNullable().defaultTo(knex.fn.now());
    t.index(['user_id']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(tbl('export_templates'));
}
