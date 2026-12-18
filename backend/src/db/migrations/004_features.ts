/** Organisationsweite Standardwerte für optionale Funktionen (Zeitausgleich, Überstunden). */
import type { Knex } from 'knex';
import { tbl } from '../knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(tbl('app_settings'), (t) => {
    t.boolean('feature_comp_time').notNullable().defaultTo(true);
    t.boolean('feature_overtime').notNullable().defaultTo(true);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(tbl('app_settings'), (t) => {
    t.dropColumn('feature_comp_time');
    t.dropColumn('feature_overtime');
  });
}
