/**
 * Benutzerverwaltung. E-Mail-Adressen werden mit dem Systemschlüssel verschlüsselt
 * (systemEncrypt, AAD "users:email"); Eindeutigkeit über systemBlindIndex(lower(email), 'email').
 * Admin-Funktionen liefern niemals Arbeitszeitdaten.
 */
import { and, asc, count, eq, ne } from 'drizzle-orm';
import type { AdminUser, AuthSource, PublicUser, Role } from '@azb/shared';
import { absences, affectedRows, db, isDuplicateError, sessions, userSettings, users, workEntries, workIntervals, type Tx } from '../db';
import { Errors } from '../errors';
import { createUserKey, deleteUserKeys, systemBlindIndex, systemDecrypt, systemEncrypt } from '../crypto/index';
import { destroyUserSessions } from '../auth/sessions';
import { logger } from '../logger';
import { assertOrganization } from './organizations';

export const ROLE_IDS: Record<Role, number> = { admin: 1, user: 2, org_admin: 3 };
const ROLE_BY_ID: Record<number, Role> = { 1: 'admin', 2: 'user', 3: 'org_admin' };
const EMAIL_AAD = 'users:email';

export type UserRow = typeof users.$inferSelect;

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

export function decryptEmail(row: Pick<UserRow, 'emailEnc'>): string {
  if (!row.emailEnc) return '';
  try {
    return systemDecrypt(row.emailEnc, EMAIL_AAD);
  } catch {
    logger.warn('E-Mail-Adresse konnte nicht entschlüsselt werden');
    return '';
  }
}

export function roleOf(row: Pick<UserRow, 'roleId'>): Role {
  return ROLE_BY_ID[row.roleId] ?? 'user';
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    email: decryptEmail(row),
    role: roleOf(row),
    authSource: row.authSource,
    organizationId: row.organizationId,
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
    createdAt: iso(row.createdAt) ?? '',
    lastLoginAt: iso(row.lastLoginAt),
  };
}

export async function findUserById(id: number, trx?: Tx | typeof db): Promise<UserRow | null> {
  const [row] = await (trx ?? db).select().from(users).where(eq(users.id, id)).limit(1);
  return row ?? null;
}

export async function findUserByUsername(username: string, trx?: Tx | typeof db): Promise<UserRow | null> {
  const [row] = await (trx ?? db).select().from(users).where(eq(users.usernameLower, normalizeUsername(username))).limit(1);
  return row ?? null;
}

export async function findUserByEmail(email: string, trx?: Tx | typeof db): Promise<UserRow | null> {
  const [row] = await (trx ?? db).select().from(users).where(eq(users.emailHash, emailHash(email))).limit(1);
  return row ?? null;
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
export async function insertUser(trx: Tx, input: CreateUserInput): Promise<number> {
  const username = input.username.trim();
  if (await findUserByUsername(username, trx)) throw Errors.conflict('Dieser Benutzername ist bereits vergeben.');
  let emailEnc: string | null = null;
  let emailHashValue: string | null = null;
  if (input.email && input.email.trim()) {
    emailHashValue = emailHash(input.email);
    if (await findUserByEmail(input.email, trx)) {
      throw Errors.conflict('Diese E-Mail-Adresse wird bereits verwendet.');
    }
    emailEnc = encryptEmail(input.email);
  }
  const now = new Date();
  try {
    const [res] = await trx.insert(users).values({
      username,
      usernameLower: normalizeUsername(username),
      emailEnc,
      emailHash: emailHashValue,
      passwordHash: input.passwordHash,
      roleId: ROLE_IDS[input.role],
      authSource: input.authSource,
      externalIdHash: input.externalIdHash ?? null,
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    const id = Number(res.insertId);
    await createUserKey(trx, id);
    return id;
  } catch (err) {
    if (isDuplicateError(err)) throw Errors.conflict('Benutzername oder E-Mail-Adresse ist bereits vergeben.');
    throw err;
  }
}

export async function touchLastLogin(userId: number): Promise<void> {
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));
}

/** Profil ändern (Benutzername nur für lokale Konten). */
export async function updateProfile(userId: number, input: { username?: string; email?: string }): Promise<UserRow> {
  return db.transaction(async (trx) => {
    const [row] = await trx.select().from(users).where(eq(users.id, userId)).for('update').limit(1);
    if (!row) throw Errors.notFound('Benutzer nicht gefunden.');
    const patch: Partial<typeof users.$inferInsert> = {};
    if (input.username !== undefined && input.username.trim() !== row.username) {
      if (row.authSource !== 'local') {
        throw Errors.validation('Der Benutzername von LDAP/AD-Konten kann nicht geändert werden.');
      }
      const lower = normalizeUsername(input.username);
      if (lower !== row.usernameLower) {
        const [other] = await trx.select({ id: users.id }).from(users).where(eq(users.usernameLower, lower)).limit(1);
        if (other) throw Errors.conflict('Dieser Benutzername ist bereits vergeben.');
      }
      patch.username = input.username.trim();
      patch.usernameLower = lower;
    }
    if (input.email !== undefined) {
      const email = input.email.trim();
      if (!email) {
        if (row.authSource === 'local') throw Errors.validation('E-Mail-Adresse ist erforderlich.');
        patch.emailEnc = null;
        patch.emailHash = null;
      } else {
        const hash = emailHash(email);
        if (hash !== row.emailHash) {
          const [other] = await trx.select({ id: users.id }).from(users).where(and(eq(users.emailHash, hash), ne(users.id, userId))).limit(1);
          if (other) throw Errors.conflict('Diese E-Mail-Adresse wird bereits verwendet.');
        }
        patch.emailEnc = encryptEmail(email);
        patch.emailHash = hash;
      }
    }
    if (Object.keys(patch).length) {
      patch.updatedAt = new Date();
      try {
        await trx.update(users).set(patch).where(eq(users.id, userId));
      } catch (err) {
        if (isDuplicateError(err)) throw Errors.conflict('Benutzername oder E-Mail-Adresse ist bereits vergeben.');
        throw err;
      }
    }
    const [updated] = await trx.select().from(users).where(eq(users.id, userId)).limit(1);
    return updated!;
  });
}

export async function updatePasswordHash(userId: number, passwordHash: string): Promise<void> {
  await db.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, userId));
}

// ---------------------------------------------------------------- Admin

export async function listUsers(): Promise<AdminUser[]> {
  const rows = await db.select().from(users).orderBy(asc(users.id));
  return rows.map(toAdminUser);
}

async function countOtherActiveAdmins(trx: Tx, excludeId: number): Promise<number> {
  // FOR UPDATE sperrt die Admin-Zeilen, damit zwei gleichzeitige Änderungen nicht beide Admins entfernen
  const rows = await trx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.roleId, ROLE_IDS.admin), eq(users.active, true), ne(users.id, excludeId)))
    .for('update');
  return rows.length;
}

export interface AdminUserPatch {
  active?: boolean;
  role?: Role;
  organizationId?: number | null;
}

export async function adminUpdateUser(actorId: number, targetId: number, patch: AdminUserPatch): Promise<AdminUser> {
  // Das eigene Unternehmen darf ein Administrator ändern, Rolle und Status nicht
  if (actorId === targetId && (patch.active !== undefined || patch.role !== undefined)) {
    throw Errors.forbidden('Sie können Ihr eigenes Konto hier nicht ändern.');
  }
  if (patch.organizationId != null) await assertOrganization(patch.organizationId);
  const updated = await db.transaction(async (trx) => {
    const [row] = await trx.select().from(users).where(eq(users.id, targetId)).for('update').limit(1);
    if (!row) throw Errors.notFound('Benutzer nicht gefunden.');
    const isActiveAdmin = roleOf(row) === 'admin' && Boolean(row.active);
    const losesAdmin = patch.active === false || (patch.role !== undefined && patch.role !== 'admin');
    if (isActiveAdmin && losesAdmin && (await countOtherActiveAdmins(trx, targetId)) === 0) {
      throw Errors.conflict('Der letzte aktive Administrator kann nicht deaktiviert oder herabgestuft werden.');
    }
    const role = patch.role ?? roleOf(row);
    const organizationId = patch.organizationId === undefined ? row.organizationId : patch.organizationId;
    if (role === 'org_admin' && organizationId === null) {
      throw Errors.validation('Ein Organisationsadmin braucht ein Unternehmen. Bitte ordnen Sie zuerst eines zu.');
    }
    // Beim Wechsel in ein anderes Unternehmen gehen die Rechte nicht stillschweigend mit
    if (role === 'org_admin' && patch.role === undefined && organizationId !== row.organizationId) {
      throw Errors.validation('Bitte entziehen Sie zuerst die Rolle Organisationsadmin, bevor Sie das Unternehmen wechseln.');
    }
    const upd: Partial<typeof users.$inferInsert> = { updatedAt: new Date(), organizationId };
    if (patch.active !== undefined) upd.active = patch.active;
    if (patch.role !== undefined) upd.roleId = ROLE_IDS[patch.role];
    await trx.update(users).set(upd).where(eq(users.id, targetId));
    if (patch.active === false) await destroyUserSessions(targetId, undefined, trx);
    const [fresh] = await trx.select().from(users).where(eq(users.id, targetId)).limit(1);
    return fresh!;
  });
  return toAdminUser(updated);
}

/** Löscht Benutzer inkl. aller Daten (CASCADE) und Schlüssel (Crypto-Shredding). */
export async function adminDeleteUser(actorId: number, targetId: number): Promise<void> {
  if (actorId === targetId) throw Errors.forbidden('Sie können Ihr eigenes Konto nicht löschen.');
  await db.transaction(async (trx) => {
    const [row] = await trx.select().from(users).where(eq(users.id, targetId)).for('update').limit(1);
    if (!row) throw Errors.notFound('Benutzer nicht gefunden.');
    if (roleOf(row) === 'admin' && Boolean(row.active) && (await countOtherActiveAdmins(trx, targetId)) === 0) {
      throw Errors.conflict('Der letzte aktive Administrator kann nicht gelöscht werden.');
    }
    await deleteUserKeys(trx, targetId);
    // Abhängige Daten explizit löschen (zusätzlich zu ON DELETE CASCADE)
    await trx.delete(workIntervals).where(eq(workIntervals.userId, targetId));
    await trx.delete(workEntries).where(eq(workEntries.userId, targetId));
    await trx.delete(absences).where(eq(absences.userId, targetId));
    await trx.delete(userSettings).where(eq(userSettings.userId, targetId));
    await trx.delete(sessions).where(eq(sessions.userId, targetId));
    const res = await trx.delete(users).where(eq(users.id, targetId));
    if (affectedRows(res) !== 1) throw Errors.notFound('Benutzer nicht gefunden.');
  });
}

export async function countUsers(): Promise<number> {
  const [r] = await db.select({ c: count() }).from(users);
  return Number(r?.c ?? 0);
}
