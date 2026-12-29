/**
 * Registrierung und Anmeldung (lokal + LDAP/AD).
 *  - Erstregistrierung atomar (Transaktion + SELECT … FOR UPDATE auf app_settings).
 *  - Login mit konstanter Laufzeit auch bei unbekannten Benutzern (Dummy-Hash).
 *  - LDAP/AD-Benutzer werden als "user" angelegt, nie als admin; lokale Konten haben Vorrang.
 */
import { and, eq } from 'drizzle-orm';
import type { LdapKind, PublicUser, Role } from '@azb/shared';
import { appSettings, db, users, writeTransaction } from '../db';
import type { ReqCtx } from '../http/ctx';
import { AppError, Errors } from '../errors';
import { hashPassword, validatePasswordPolicy, verifyPassword } from '../security/password';
import { isDirectoryLoginEnabled, ldapAuthenticate } from '../ldap/index';
import { systemBlindIndex } from '../crypto/index';
import {
  emailHash,
  findUserById,
  findUserByEmail,
  findUserByUsername,
  insertUser,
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

export async function register(req: ReqCtx, input: RegisterInput): Promise<{ user: PublicUser; role: Role }> {
  if (input.password !== input.passwordConfirm) {
    throw Errors.validation('Die Passwörter stimmen nicht überein.', { fields: { passwordConfirm: 'Die Passwörter stimmen nicht überein.' } });
  }
  const policy = validatePasswordPolicy(input.password, { username: input.username, email: input.email });
  if (policy.length) throw Errors.validation(policy[0], { errors: policy });

  // Schneller Vorab-Check ohne Hash-Berechnung (wird in der Transaktion wiederholt)
  const [pre] = await db.select().from(appSettings).where(eq(appSettings.id, 1)).limit(1);
  if (pre && pre.adminInitialized && !pre.registrationEnabled) {
    throw new AppError(403, 'REGISTRATION_DISABLED', 'Die Registrierung ist derzeit deaktiviert.');
  }

  const passwordHash = await hashPassword(input.password);

  const { userId, role } = await db.transaction(async (trx) => {
    const [settings] = await trx.select().from(appSettings).where(eq(appSettings.id, 1)).for('update').limit(1);
    if (!settings) throw new Error('app_settings fehlt – Migrationen ausgeführt?');
    const firstUser = !settings.adminInitialized;
    if (!firstUser && !settings.registrationEnabled) {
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
      await trx
        .update(appSettings)
        .set({ adminInitialized: true, registrationEnabled: false, updatedAt: new Date() })
        .where(eq(appSettings.id, 1));
    }
    return { userId: id, role: r };
  });

  const row = (await findUserById(userId))!;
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
  const [existing] = await db.select().from(users).where(and(eq(users.authSource, kind), eq(users.externalIdHash, extHash))).limit(1);
  if (existing) return existing;

  // Namenskollision mit einem anderen Konto (lokal oder anderer Quelle) → kein LDAP-Login
  const clash = await findUserByUsername(dirUsername);
  if (clash) {
    logger.warn({ kind }, 'Verzeichnis-Login abgewiesen: Benutzername bereits durch anderes Konto belegt');
    return null;
  }

  // Auto-Provisioning als "user" (nie admin)
  try {
    const id = await writeTransaction(async (trx) => {
      let email: string | null = result.email?.trim() || null;
      if (email) {
        const dup = await findUserByEmail(email, trx);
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
    return (await findUserById(id)) ?? null;
  } catch (err) {
    logger.warn({ err: describeError(err), kind }, 'Verzeichnisbenutzer konnte nicht angelegt werden');
    return null;
  }
}

/**
 * Prüft Zugangsdaten. Liefert den Benutzer oder wirft 401 mit generischer Meldung.
 * Schreibt Audit-Einträge für Erfolg und Fehlschlag (ohne Passwort).
 */
export async function login(req: ReqCtx, username: string, password: string, method: LoginMethod = 'auto'): Promise<UserRow> {
  const fail = async (reason: string, userId: number | null = null): Promise<never> => {
    await auditAs(req, null, 'auth.login_failed', userId ? { type: 'user', id: userId } : undefined, {
      username: username.slice(0, 64),
      method,
      reason,
    });
    throw new AppError(401, 'UNAUTHORIZED', LOGIN_FAILED_MESSAGE);
  };

  const local = (await findUserByUsername(username)) ?? undefined;
  let user: UserRow | null = null;

  if (local && local.authSource === 'local') {
    // Lokales Konto hat immer Vorrang; Verzeichnis-Login für diesen Namen ausgeschlossen
    if (method === 'ldap' || method === 'ad') {
      await verifyPassword(await dummyHash(), password).catch(() => false);
      return fail('local_account_conflict', local.id);
    }
    const ok = local.passwordHash ? await verifyPassword(local.passwordHash, password).catch(() => false) : false;
    if (!ok) return fail('bad_password', local.id);
    user = local;
  } else if (local && (local.authSource === 'ldap' || local.authSource === 'ad')) {
    if (method !== 'auto' && method !== local.authSource) {
      await verifyPassword(await dummyHash(), password).catch(() => false);
      return fail('wrong_method', local.id);
    }
    try {
      user = await tryDirectoryLogin(local.authSource, username, password);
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
  await auditAs(req, user.id, 'auth.login', { type: 'user', id: user.id }, { method: user.authSource });
  return user;
}

export async function changePassword(
  req: ReqCtx,
  userId: number,
  input: { currentPassword: string; newPassword: string; newPasswordConfirm: string },
): Promise<void> {
  const row = await findUserById(userId);
  if (!row) throw Errors.unauthorized();
  if (row.authSource !== 'local' || !row.passwordHash) {
    throw Errors.forbidden('Das Passwort von LDAP/AD-Konten wird im Verzeichnis verwaltet.');
  }
  const ok = await verifyPassword(row.passwordHash, input.currentPassword).catch(() => false);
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
  await db.update(users).set({ passwordHash: hash, updatedAt: new Date() }).where(eq(users.id, userId));
}
