/** Erscheinungsbild des Systems (vom Administrator): Standard-Akzentfarbe und Logo. Keine personenbezogenen Daten. */
import type { Knex } from 'knex';
import { tbl } from '../knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(tbl('branding'), (t) => {
    t.engine('InnoDB');
    t.charset('utf8mb4');
    t.collate('utf8mb4_unicode_ci');
    t.tinyint('id').unsigned().primary();
    t.string('default_accent', 7).nullable();
    t.string('logo_mime', 32).nullable();
    t.specificType('logo_data', 'mediumblob').nullable();
    t.integer('logo_version').unsigned().notNullable().defaultTo(0);
    t.datetime('updated_at').notNullable().defaultTo(knex.fn.now());
  });
  await knex(tbl('branding')).insert({ id: 1, updated_at: new Date() });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(tbl('branding'));
}
