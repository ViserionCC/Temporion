/**
 * Drizzle-Schema (MySQL/MariaDB). Alle Tabellennamen tragen den Präfix DB_TABLE_PREFIX
 * (Tests: "test_"), damit die App in einer bestehenden Datenbank neben fremden Tabellen liegt.
 * Die DDL liegt in ./migrations.ts (handgeschrieben, präfixfähig) – dieses Schema nur für Abfragen.
 *
 * WICHTIG: Persönliche Daten stehen ausschließlich verschlüsselt in *_enc-Spalten.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  customType,
  datetime,
  index,
  int,
  mediumtext,
  mysqlEnum,
  mysqlTableCreator,
  text,
  tinyint,
  unique,
  varchar,
} from 'drizzle-orm/mysql-core';
import { getConfig } from '../config';

const prefix = getConfig().DB_TABLE_PREFIX;
const table = mysqlTableCreator((name) => `${prefix}${name}`);

/** Tabellenname inkl. Präfix (für rohes SQL und die Migrationen). */
export function tbl(name: string): string {
  return `${prefix}${name}`;
}

const longtext = customType<{ data: string }>({ dataType: () => 'longtext' });
const mediumblob = customType<{ data: Buffer }>({
  dataType: () => 'mediumblob',
  fromDriver: (v) => (Buffer.isBuffer(v) ? v : Buffer.from(v as ArrayBuffer)),
});

const now = () => sql`CURRENT_TIMESTAMP`;
const dt = (name: string) => datetime(name, { mode: 'date' });

export const appSettings = table('app_settings', {
  id: tinyint('id', { unsigned: true }).primaryKey(),
  adminInitialized: boolean('admin_initialized').notNull().default(false),
  registrationEnabled: boolean('registration_enabled').notNull().default(true),
  updatedAt: dt('updated_at').notNull().default(now()),
  featureCompTime: boolean('feature_comp_time').notNull().default(true),
  featureOvertime: boolean('feature_overtime').notNull().default(true),
});

export const roles = table('roles', {
  id: tinyint('id', { unsigned: true }).primaryKey(),
  name: varchar('name', { length: 32 }).notNull().unique(),
});

export const organizations = table('organizations', {
  id: int('id', { unsigned: true }).autoincrement().primaryKey(),
  name: varchar('name', { length: 80 }).notNull().unique(),
  createdAt: dt('created_at').notNull().default(now()),
});

export const users = table(
  'users',
  {
    id: int('id', { unsigned: true }).autoincrement().primaryKey(),
    username: varchar('username', { length: 64 }).notNull(),
    usernameLower: varchar('username_lower', { length: 64 }).notNull().unique(),
    emailEnc: text('email_enc'),
    emailHash: char('email_hash', { length: 64 }).unique(),
    passwordHash: varchar('password_hash', { length: 255 }),
    roleId: tinyint('role_id', { unsigned: true }).notNull(),
    authSource: mysqlEnum('auth_source', ['local', 'ldap', 'ad']).notNull().default('local'),
    externalIdHash: char('external_id_hash', { length: 64 }),
    active: boolean('active').notNull().default(true),
    createdAt: dt('created_at').notNull().default(now()),
    updatedAt: dt('updated_at').notNull().default(now()),
    lastLoginAt: dt('last_login_at'),
    organizationId: int('organization_id', { unsigned: true }),
  },
  (t) => [index('users_external_id_hash_index').on(t.externalIdHash)],
);

export const sessions = table('sessions', {
  id: char('id', { length: 64 }).primaryKey(),
  userId: int('user_id', { unsigned: true }).notNull(),
  createdAt: dt('created_at').notNull(),
  lastSeenAt: dt('last_seen_at').notNull(),
  expiresAt: dt('expires_at').notNull(),
  ip: varchar('ip', { length: 45 }),
});

export const encryptionKeys = table(
  'encryption_keys',
  {
    id: int('id', { unsigned: true }).autoincrement().primaryKey(),
    userId: int('user_id', { unsigned: true }).notNull(),
    keyVersion: int('key_version').notNull(),
    wrappedDek: text('wrapped_dek').notNull(),
    masterKeyId: varchar('master_key_id', { length: 32 }).notNull(),
    status: mysqlEnum('status', ['active', 'retired']).notNull().default('active'),
    createdAt: dt('created_at').notNull().default(now()),
    rotatedAt: dt('rotated_at'),
  },
  (t) => [unique('encryption_keys_user_id_key_version_unique').on(t.userId, t.keyVersion)],
);

export const userSettings = table('user_settings', {
  userId: int('user_id', { unsigned: true }).primaryKey(),
  payloadEnc: mediumtext('payload_enc').notNull(),
  updatedAt: dt('updated_at').notNull().default(now()),
});

export const workEntries = table(
  'work_entries',
  {
    id: char('id', { length: 36 }).primaryKey(),
    userId: int('user_id', { unsigned: true }).notNull(),
    dayKey: char('day_key', { length: 64 }).notNull(),
    payloadEnc: text('payload_enc').notNull(),
    createdAt: dt('created_at').notNull().default(now()),
    updatedAt: dt('updated_at').notNull().default(now()),
  },
  (t) => [unique('work_entries_user_id_day_key_unique').on(t.userId, t.dayKey)],
);

export const workIntervals = table('work_intervals', {
  id: char('id', { length: 36 }).primaryKey(),
  entryId: char('entry_id', { length: 36 }).notNull(),
  userId: int('user_id', { unsigned: true }).notNull(),
  kind: mysqlEnum('kind', ['work', 'break']).notNull(),
  position: int('position').notNull(),
  payloadEnc: text('payload_enc').notNull(),
});

export const absences = table(
  'absences',
  {
    id: char('id', { length: 36 }).primaryKey(),
    userId: int('user_id', { unsigned: true }).notNull(),
    dayKey: char('day_key', { length: 64 }).notNull(),
    payloadEnc: text('payload_enc').notNull(),
    createdAt: dt('created_at').notNull().default(now()),
    updatedAt: dt('updated_at').notNull().default(now()),
  },
  (t) => [unique('absences_user_id_day_key_unique').on(t.userId, t.dayKey)],
);

export const ldapSettings = table('ldap_settings', {
  kind: mysqlEnum('kind', ['ldap', 'ad']).primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  configJson: text('config_json').notNull(),
  bindPasswordEnc: text('bind_password_enc'),
  updatedAt: dt('updated_at').notNull().default(now()),
  updatedBy: int('updated_by', { unsigned: true }),
});

export const auditLogs = table(
  'audit_logs',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    actorUserId: int('actor_user_id', { unsigned: true }),
    action: varchar('action', { length: 64 }).notNull(),
    targetType: varchar('target_type', { length: 32 }),
    targetId: varchar('target_id', { length: 64 }),
    ip: varchar('ip', { length: 45 }),
    details: text('details'),
    createdAt: dt('created_at').notNull().default(now()),
  },
  (t) => [index('audit_logs_actor_user_id_index').on(t.actorUserId), index('audit_logs_created_at_index').on(t.createdAt)],
);

export const branding = table('branding', {
  id: tinyint('id', { unsigned: true }).primaryKey(),
  defaultAccent: varchar('default_accent', { length: 7 }),
  logoMime: varchar('logo_mime', { length: 32 }),
  logoData: mediumblob('logo_data'),
  logoVersion: int('logo_version', { unsigned: true }).notNull().default(0),
  updatedAt: dt('updated_at').notNull().default(now()),
  appName: varchar('app_name', { length: 60 }),
});

export const orgTemplates = table('org_templates', {
  id: varchar('id', { length: 36 }).primaryKey(),
  payloadEnc: mediumtext('payload_enc').notNull(),
  fileEnc: longtext('file_enc').notNull(),
  createdBy: int('created_by', { unsigned: true }),
  /** null = gemeinsame Vorlage für alle Unternehmen */
  organizationId: int('organization_id', { unsigned: true }),
  createdAt: dt('created_at').notNull().default(now()),
  updatedAt: dt('updated_at').notNull().default(now()),
});
