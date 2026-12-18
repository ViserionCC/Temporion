/**
 * Registrierung und Anmeldung (lokal + LDAP/AD).
 *  - Erstregistrierung atomar (Transaktion + SELECT … FOR UPDATE auf app_settings).
 *  - Login mit konstanter Laufzeit auch bei unbekannten Benutzern (Dummy-Hash).
 *  - LDAP/AD-Benutzer werden als "user" angelegt, nie als admin; lokale Konten haben Vorrang.
 */
import type { Request } from 'express';
import type { LdapKind, PublicUser, Role } from '@azb/shared';
import { db, tbl } from '../db/knex';
import { AppError, Errors } from '../errors';
import { hashPassword, validatePasswordPolicy, verifyPassword } from '../security/password';
import { isDirectoryLoginEnabled, ldapAuthenticate } from '../ldap/index';
import { systemBlindIndex } from '../crypto/index';
import {
  emailHash,
  findUserByUsername,
  insertUser,
  normalizeUsername,
  toPublicUser,
  touchLastLogin,
  type UserRow,
} from '../services/users';
import { auditAs } from '../services/audit';
import { describeError, logger } from '../logger';

export const LOGIN_FAILED_MESSAGE = 'Benutzername oder Passwort falsch.';

let dummyHashPromise: Promise<string> | null = null;
/** Hash eines zufälligen Passworts – wird bei unbekannten Benutzern geprüft (Timing-Angleichung). */
function dummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(`dummy-${Math.random().toString(36)}-${Date.now()}`);
  return dummyHashPromise;
}

/** Vorab berechnen, damit der erste Login nicht langsamer ist */
export function warmUpAuth(): void {
  void dummyHash().catch(() => {
    dummyHashPromise = null;
  });
}

export interface RegisterInput {
  username: string;
  email: string;
  password: string;
  passwordConfirm: string;
}

export async function register(req: Request, input: RegisterInput): Promise<{ user: PublicUser; role: Role }> {
  if (input.password !== input.passwordConfirm) {
    throw Errors.validation('Die Passwörter stimmen nicht überein.', { fields: { passwordConfirm: 'Die Passwörter stimmen nicht überein.' } });
  }
  const policy = validatePasswordPolicy(input.password, { username: input.username, email: input.email });
  if (policy.length) throw Errors.validation(policy[0], { errors: policy });

  // Schneller Vorab-Check ohne Hash-Berechnung (wird in der Transaktion wiederholt)
  const pre = await db(tbl('app_settings')).where({ id: 1 }).first();
  if (pre && pre.admin_initialized && !pre.registration_enabled) {
    throw new AppError(403, 'REGISTRATION_DISABLED', 'Die Registrierung ist derzeit deaktiviert.');
  }

  const passwordHash = await hashPassword(input.password);

  const { userId, role } = await db.transaction(async (trx) => {
    const settings = await trx(tbl('app_settings')).where({ id: 1 }).forUpdate().first();
    if (!settings) throw new Error('app_settings fehlt – Migrationen ausgeführt?');
    const firstUser = !settings.admin_initialized;
    if (!firstUser && !settings.registration_enabled) {
      throw new AppError(403, 'REGISTRATION_DISABLED', 'Die Registrierung ist derzeit deaktiviert.');
    }
    const r: Role = firstUser ? 'admin' : 'user';
    const id = await insertUser(trx, {
      username: input.username,
      email: input.email,
      passwordHash,
      role: r,
      authSource: 'local',
    });
    if (firstUser) {
      // Ersteinrichtung abgeschlossen: weitere Registrierungen standardmäßig aus
      await trx(tbl('app_settings')).where({ id: 1 }).update({
        admin_initialized: true,
        registration_enabled: false,
        updated_at: new Date(),
      });
    }
    return { userId: id, role: r };
  });

  const row = (await db(tbl('users')).where({ id: userId }).first()) as UserRow;
  await auditAs(req, userId, 'user.register', { type: 'user', id: userId }, { role, firstAdmin: role === 'admin' });
  return { user: toPublicUser(row), role };
}

export type LoginMethod = 'local' | 'ldap' | 'ad' | 'auto';

async function enabledDirectoryKinds(): Promise<LdapKind[]> {
  const kinds: LdapKind[] = [];
  for (const kind of ['ldap', 'ad'] as const) {
    try {
      if (await isDirectoryLoginEnabled(kind)) kinds.push(kind);
    } catch (err) {
      logger.warn({ err: describeError(err), kind }, 'LDAP-Konfiguration konnte nicht gelesen werden');
    }
  }
  return kinds;
}

function externalIdHash(kind: LdapKind, externalId: string): string {
  return systemBlindIndex(externalId, `ldap-external:${kind}`);
}

async function tryDirectoryLogin(kind: LdapKind, username: string, password: string): Promise<UserRow | null> {
  let result: Awaited<ReturnType<typeof ldapAuthenticate>>;
  try {
    result = await ldapAuthenticate(kind, username, password);
  } catch (err) {
    // Technischer Fehler (Verzeichnis nicht erreichbar) → als 503 weitergeben
    if (err instanceof AppError && err.status >= 500) throw err;
    logger.warn({ err: describeError(err), kind }, 'Verzeichnis-Anmeldung fehlgeschlagen');
    return null;
  }
  if (!result) return null;
  const extHash = externalIdHash(kind, result.externalId);
  const dirUsername = (result.username || username).trim().slice(0, 64);

  // Bereits bekannter Verzeichnisbenutzer?
  const existing = (await db(tbl('users')).where({ auth_source: kind, external_id_hash: extHash }).first()) as UserRow | undefined;
  if (existing) return existing;

  // Namenskollision mit einem anderen Konto (lokal oder anderer Quelle) → kein LDAP-Login
  const clash = await findUserByUsername(dirUsername);
  if (clash) {
    logger.warn({ kind }, 'Verzeichnis-Login abgewiesen: Benutzername bereits durch anderes Konto belegt');
    return null;
  }

  // Auto-Provisioning als "user" (nie admin)
  try {
    const id = await db.transaction(async (trx) => {
      let email: string | null = result.email?.trim() || null;
      if (email) {
        const dup = await trx(tbl('users')).where({ email_hash: emailHash(email) }).first();
        if (dup) email = null; // E-Mail bereits vergeben → ohne E-Mail anlegen
      }
      return insertUser(trx, {
        username: dirUsername,
        email,
        passwordHash: null,
        role: 'user',
        authSource: kind,
        externalIdHash: extHash,
      });
    });
    await auditAs(null, id, 'user.provisioned', { type: 'user', id }, { source: kind });
    return (await db(tbl('users')).where({ id }).first()) as UserRow;
  } catch (err) {
    logger.warn({ err: describeError(err), kind }, 'Verzeichnisbenutzer konnte nicht angelegt werden');
    return null;
  }
}

/**
 * Prüft Zugangsdaten. Liefert den Benutzer oder wirft 401 mit generischer Meldung.
 * Schreibt Audit-Einträge für Erfolg und Fehlschlag (ohne Passwort).
 */
export async function login(req: Request, username: string, password: string, method: LoginMethod = 'auto'): Promise<UserRow> {
  const fail = async (reason: string, userId: number | null = null): Promise<never> => {
    await auditAs(req, null, 'auth.login_failed', userId ? { type: 'user', id: userId } : undefined, {
      username: username.slice(0, 64),
      method,
      reason,
    });
    throw new AppError(401, 'UNAUTHORIZED', LOGIN_FAILED_MESSAGE);
  };

  const local = await db(tbl('users')).where({ username_lower: normalizeUsername(username) }).first() as UserRow | undefined;
  let user: UserRow | null = null;

  if (local && local.auth_source === 'local') {
    // Lokales Konto hat immer Vorrang; Verzeichnis-Login für diesen Namen ausgeschlossen
    if (method === 'ldap' || method === 'ad') {
      await verifyPassword(await dummyHash(), password).catch(() => false);
      return fail('local_account_conflict', local.id);
    }
    const ok = local.password_hash ? await verifyPassword(local.password_hash, password).catch(() => false) : false;
    if (!ok) return fail('bad_password', local.id);
    user = local;
  } else if (local && (local.auth_source === 'ldap' || local.auth_source === 'ad')) {
    if (method !== 'auto' && method !== local.auth_source) {
      await verifyPassword(await dummyHash(), password).catch(() => false);
      return fail('wrong_method', local.id);
    }
    try {
      user = await tryDirectoryLogin(local.auth_source, username, password);
    } catch (err) {
      await auditAs(req, null, 'auth.login_failed', { type: 'user', id: local.id }, { username: username.slice(0, 64), method, reason: 'directory_unavailable' });
      throw err;
    }
    if (!user || user.id !== local.id) return fail('directory_rejected', local.id);
  } else {
    // Unbekannter Benutzer
    if (method === 'local') {
      await verifyPassword(await dummyHash(), password).catch(() => false);
      return fail('unknown_user');
    }
    const enabled = await enabledDirectoryKinds();
    const kinds = method === 'auto' ? enabled : enabled.filter((k) => k === method);
    if (!kinds.length) {
      await verifyPassword(await dummyHash(), password).catch(() => false);
      return fail('unknown_user');
    }
    let unavailable: unknown = null;
    for (const kind of kinds) {
      try {
        user = await tryDirectoryLogin(kind, username, password);
      } catch (err) {
        unavailable = err;
        user = null;
      }
      if (user) break;
    }
    if (!user && unavailable) {
      await auditAs(req, null, 'auth.login_failed', undefined, { username: username.slice(0, 64), method, reason: 'directory_unavailable' });
      throw unavailable;
    }
    if (!user) return fail('directory_rejected');
  }

  if (!user.active) return fail('inactive', user.id);
  await touchLastLogin(user.id);
  await auditAs(req, user.id, 'auth.login', { type: 'user', id: user.id }, { method: user.auth_source });
  return user;
}

export async function changePassword(
  req: Request,
  userId: number,
  input: { currentPassword: string; newPassword: string; newPasswordConfirm: string },
): Promise<void> {
  const row = (await db(tbl('users')).where({ id: userId }).first()) as UserRow | undefined;
  if (!row) throw Errors.unauthorized();
  if (row.auth_source !== 'local' || !row.password_hash) {
    throw Errors.forbidden('Das Passwort von LDAP/AD-Konten wird im Verzeichnis verwaltet.');
  }
  const ok = await verifyPassword(row.password_hash, input.currentPassword).catch(() => false);
  if (!ok) {
    await auditAs(req, userId, 'auth.password_change_failed', { type: 'user', id: userId });
    throw Errors.validation('Das aktuelle Passwort ist falsch.', { fields: { currentPassword: 'Das aktuelle Passwort ist falsch.' } });
  }
  if (input.newPassword !== input.newPasswordConfirm) {
    throw Errors.validation('Die neuen Passwörter stimmen nicht überein.', { fields: { newPasswordConfirm: 'Die Passwörter stimmen nicht überein.' } });
  }
  const email = toPublicUser(row).email;
  const policy = validatePasswordPolicy(input.newPassword, { username: row.username, email });
  if (policy.length) throw Errors.validation(policy[0], { errors: policy });
  const hash = await hashPassword(input.newPassword);
  await db(tbl('users')).where({ id: userId }).update({ password_hash: hash, updated_at: new Date() });
}
