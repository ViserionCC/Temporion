/**
 * Benutzerverwaltung. E-Mail-Adressen werden mit dem Systemschlüssel verschlüsselt
 * (systemEncrypt, AAD "users:email"); Eindeutigkeit über systemBlindIndex(lower(email), 'email').
 * Admin-Funktionen liefern niemals Arbeitszeitdaten.
 */
import type { Knex } from 'knex';
import type { AdminUser, AuthSource, PublicUser, Role } from '@azb/shared';
import { db, isDuplicateError, tbl } from '../db/knex';
import { Errors } from '../errors';
import { createUserKey, deleteUserKeys, systemBlindIndex, systemDecrypt, systemEncrypt } from '../crypto/index';
import { destroyUserSessions } from '../auth/sessions';
import { logger } from '../logger';

export const ROLE_IDS: Record<Role, number> = { admin: 1, user: 2 };
const ROLE_BY_ID: Record<number, Role> = { 1: 'admin', 2: 'user' };
const EMAIL_AAD = 'users:email';

export interface UserRow {
  id: number;
  username: string;
  username_lower: string;
  email_enc: string | null;
  email_hash: string | null;
  password_hash: string | null;
  role_id: number;
  auth_source: AuthSource;
  external_id_hash: string | null;
  active: number | boolean;
  created_at: Date;
  updated_at: Date;
  last_login_at: Date | null;
}

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function emailHash(email: string): string {
  return systemBlindIndex(normalizeEmail(email), 'email');
}

export function encryptEmail(email: string): string {
  return systemEncrypt(email.trim(), EMAIL_AAD);
}

export function decryptEmail(row: Pick<UserRow, 'email_enc'>): string {
  if (!row.email_enc) return '';
  try {
    return systemDecrypt(row.email_enc, EMAIL_AAD);
  } catch {
    logger.warn('E-Mail-Adresse konnte nicht entschlüsselt werden');
    return '';
  }
}

export function roleOf(row: Pick<UserRow, 'role_id'>): Role {
  return ROLE_BY_ID[row.role_id] ?? 'user';
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    email: decryptEmail(row),
    role: roleOf(row),
    authSource: row.auth_source,
  };
}

function iso(d: Date | string | null): string | null {
  if (!d) return null;
  return new Date(d).toISOString();
}

export function toAdminUser(row: UserRow): AdminUser {
  return {
    ...toPublicUser(row),
    active: Boolean(row.active),
    createdAt: iso(row.created_at) ?? '',
    lastLoginAt: iso(row.last_login_at),
  };
}

export async function findUserById(id: number, trx?: Knex.Transaction): Promise<UserRow | null> {
  const row = await (trx ?? db)(tbl('users')).where({ id }).first();
  return (row as UserRow | undefined) ?? null;
}

export async function findUserByUsername(username: string, trx?: Knex.Transaction): Promise<UserRow | null> {
  const row = await (trx ?? db)(tbl('users')).where({ username_lower: normalizeUsername(username) }).first();
  return (row as UserRow | undefined) ?? null;
}

export async function findUserByEmail(email: string, trx?: Knex.Transaction): Promise<UserRow | null> {
  const row = await (trx ?? db)(tbl('users')).where({ email_hash: emailHash(email) }).first();
  return (row as UserRow | undefined) ?? null;
}

export interface CreateUserInput {
  username: string;
  email: string | null;
  passwordHash: string | null;
  role: Role;
  authSource: AuthSource;
  externalIdHash?: string | null;
}

/**
 * Legt einen Benutzer inkl. Datenschlüssel (DEK) innerhalb der übergebenen Transaktion an.
 * Prüft Eindeutigkeit von Benutzername und E-Mail (409).
 */
export async function insertUser(trx: Knex.Transaction, input: CreateUserInput): Promise<number> {
  const username = input.username.trim();
  if (await findUserByUsername(username, trx)) throw Errors.conflict('Dieser Benutzername ist bereits vergeben.');
  let emailEnc: string | null = null;
  let emailHashValue: string | null = null;
  if (input.email && input.email.trim()) {
    emailHashValue = emailHash(input.email);
    if (await trx(tbl('users')).where({ email_hash: emailHashValue }).first()) {
      throw Errors.conflict('Diese E-Mail-Adresse wird bereits verwendet.');
    }
    emailEnc = encryptEmail(input.email);
  }
  const now = new Date();
  try {
    const [id] = await trx(tbl('users')).insert({
      username,
      username_lower: normalizeUsername(username),
      email_enc: emailEnc,
      email_hash: emailHashValue,
      password_hash: input.passwordHash,
      role_id: ROLE_IDS[input.role],
      auth_source: input.authSource,
      external_id_hash: input.externalIdHash ?? null,
      active: true,
      created_at: now,
      updated_at: now,
    });
    await createUserKey(trx, Number(id));
    return Number(id);
  } catch (err) {
    if (isDuplicateError(err)) throw Errors.conflict('Benutzername oder E-Mail-Adresse ist bereits vergeben.');
    throw err;
  }
}

export async function touchLastLogin(userId: number): Promise<void> {
  await db(tbl('users')).where({ id: userId }).update({ last_login_at: new Date() });
}

/** Profil ändern (Benutzername nur für lokale Konten). */
export async function updateProfile(userId: number, input: { username?: string; email?: string }): Promise<UserRow> {
  return db.transaction(async (trx) => {
    const row = await trx(tbl('users')).where({ id: userId }).forUpdate().first() as UserRow | undefined;
    if (!row) throw Errors.notFound('Benutzer nicht gefunden.');
    const patch: Record<string, unknown> = {};
    if (input.username !== undefined && input.username.trim() !== row.username) {
      if (row.auth_source !== 'local') {
        throw Errors.validation('Der Benutzername von LDAP/AD-Konten kann nicht geändert werden.');
      }
      const lower = normalizeUsername(input.username);
      if (lower !== row.username_lower) {
        const other = await trx(tbl('users')).where({ username_lower: lower }).first();
        if (other) throw Errors.conflict('Dieser Benutzername ist bereits vergeben.');
      }
      patch.username = input.username.trim();
      patch.username_lower = lower;
    }
    if (input.email !== undefined) {
      const email = input.email.trim();
      if (!email) {
        if (row.auth_source === 'local') throw Errors.validation('E-Mail-Adresse ist erforderlich.');
        patch.email_enc = null;
        patch.email_hash = null;
      } else {
        const hash = emailHash(email);
        if (hash !== row.email_hash) {
          const other = await trx(tbl('users')).where({ email_hash: hash }).whereNot({ id: userId }).first();
          if (other) throw Errors.conflict('Diese E-Mail-Adresse wird bereits verwendet.');
        }
        patch.email_enc = encryptEmail(email);
        patch.email_hash = hash;
      }
    }
    if (Object.keys(patch).length) {
      patch.updated_at = new Date();
      try {
        await trx(tbl('users')).where({ id: userId }).update(patch);
      } catch (err) {
        if (isDuplicateError(err)) throw Errors.conflict('Benutzername oder E-Mail-Adresse ist bereits vergeben.');
        throw err;
      }
    }
    return (await trx(tbl('users')).where({ id: userId }).first()) as UserRow;
  });
}

export async function updatePasswordHash(userId: number, passwordHash: string): Promise<void> {
  await db(tbl('users')).where({ id: userId }).update({ password_hash: passwordHash, updated_at: new Date() });
}

// ---------------------------------------------------------------- Admin

export async function listUsers(): Promise<AdminUser[]> {
  const rows = (await db(tbl('users')).select('*').orderBy('id', 'asc')) as UserRow[];
  return rows.map(toAdminUser);
}

async function countOtherActiveAdmins(trx: Knex.Transaction, excludeId: number): Promise<number> {
  // FOR UPDATE sperrt die Admin-Zeilen, damit zwei gleichzeitige Änderungen nicht beide Admins entfernen
  const rows = await trx(tbl('users'))
    .select('id')
    .where({ role_id: ROLE_IDS.admin, active: true })
    .whereNot({ id: excludeId })
    .forUpdate();
  return rows.length;
}

export async function adminUpdateUser(actorId: number, targetId: number, patch: { active?: boolean; role?: Role }): Promise<AdminUser> {
  if (actorId === targetId) throw Errors.forbidden('Sie können Ihr eigenes Konto hier nicht ändern.');
  const updated = await db.transaction(async (trx) => {
    const row = (await trx(tbl('users')).where({ id: targetId }).forUpdate().first()) as UserRow | undefined;
    if (!row) throw Errors.notFound('Benutzer nicht gefunden.');
    const isActiveAdmin = roleOf(row) === 'admin' && Boolean(row.active);
    const losesAdmin = (patch.active === false || patch.role === 'user');
    if (isActiveAdmin && losesAdmin && (await countOtherActiveAdmins(trx, targetId)) === 0) {
      throw Errors.conflict('Der letzte aktive Administrator kann nicht deaktiviert oder herabgestuft werden.');
    }
    const upd: Record<string, unknown> = { updated_at: new Date() };
    if (patch.active !== undefined) upd.active = patch.active;
    if (patch.role !== undefined) upd.role_id = ROLE_IDS[patch.role];
    await trx(tbl('users')).where({ id: targetId }).update(upd);
    if (patch.active === false) await destroyUserSessions(targetId, undefined, trx);
    return (await trx(tbl('users')).where({ id: targetId }).first()) as UserRow;
  });
  return toAdminUser(updated);
}

/** Löscht Benutzer inkl. aller Daten (CASCADE) und Schlüssel (Crypto-Shredding). */
export async function adminDeleteUser(actorId: number, targetId: number): Promise<void> {
  if (actorId === targetId) throw Errors.forbidden('Sie können Ihr eigenes Konto nicht löschen.');
  await db.transaction(async (trx) => {
    const row = (await trx(tbl('users')).where({ id: targetId }).forUpdate().first()) as UserRow | undefined;
    if (!row) throw Errors.notFound('Benutzer nicht gefunden.');
    if (roleOf(row) === 'admin' && Boolean(row.active) && (await countOtherActiveAdmins(trx, targetId)) === 0) {
      throw Errors.conflict('Der letzte aktive Administrator kann nicht gelöscht werden.');
    }
    await deleteUserKeys(trx, targetId);
    // Abhängige Daten explizit löschen (zusätzlich zu ON DELETE CASCADE)
    await trx(tbl('work_intervals')).where({ user_id: targetId }).delete();
    await trx(tbl('work_entries')).where({ user_id: targetId }).delete();
    await trx(tbl('absences')).where({ user_id: targetId }).delete();
    await trx(tbl('user_settings')).where({ user_id: targetId }).delete();
    await trx(tbl('sessions')).where({ user_id: targetId }).delete();
    await trx(tbl('users')).where({ id: targetId }).delete();
  });
}

export async function countUsers(): Promise<number> {
  const r = await db(tbl('users')).count<{ c: number }[]>({ c: '*' });
  return Number(r[0]?.c ?? 0);
}
