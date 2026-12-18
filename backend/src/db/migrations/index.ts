/**
 * Programmatische Migrationsliste (funktioniert auch gebündelt mit tsup,
 * da keine Dateien zur Laufzeit gesucht werden). Neue Migrationen hier anhängen.
 */
import type { Knex } from 'knex';
import * as m001 from './001_initial';
import * as m002 from './002_export_templates';
import * as m003 from './003_branding';
import * as m004 from './004_features';
import * as m005 from './005_app_name';
import * as m006 from './006_org_templates';

export interface MigrationModule {
  up: (knex: Knex) => Promise<void>;
  down: (knex: Knex) => Promise<void>;
}

export const migrations: Array<{ name: string; module: MigrationModule }> = [
  { name: '001_initial', module: m001 },
  { name: '002_export_templates', module: m002 },
  { name: '003_branding', module: m003 },
  { name: '004_features', module: m004 },
  { name: '005_app_name', module: m005 },
  { name: '006_org_templates', module: m006 },
];
