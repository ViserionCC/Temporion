/** Anpassbarer Anwendungsname (Branding); NULL = Standardname. */
import type { Knex } from 'knex';
import { tbl } from '../knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(tbl('branding'), (t) => {
    t.string('app_name', 60).nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(tbl('branding'), (t) => {
    t.dropColumn('app_name');
  });
}
