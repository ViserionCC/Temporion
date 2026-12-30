/** Authentifizierungs-Middleware: requireAuth setzt ctx.user, requireAdmin/requireTemplateAdmin prüfen die Rolle. */
import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { Errors } from '../errors';
import { SESSION_COOKIE, clearSessionCookie, destroySession, validateSessionToken } from '../auth/sessions';
import type { AppContext, AppEnv, AuthUser } from '../http/ctx';
import { decryptEmail, findUserById, roleOf } from '../services/users';

export type { AuthUser } from '../http/ctx';

/** Ermittelt den angemeldeten Benutzer aus dem Session-Cookie (oder null) und setzt ihn im Kontext. */
export async function resolveSession(c: AppContext): Promise<AuthUser | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const session = await validateSessionToken(token);
  if (!session) {
    clearSessionCookie(c);
    return null;
  }
  const row = await findUserById(session.userId);
  if (!row || !row.active) {
    await destroySession(session.id);
    clearSessionCookie(c);
    return null;
  }
  const ctx = c.get('ctx');
  ctx.sessionId = session.id;
  ctx.user = {
    id: row.id,
    username: row.username,
    email: decryptEmail(row),
    role: roleOf(row),
    authSource: row.authSource,
    organizationId: row.organizationId,
  };
  return ctx.user;
}

/** Setzt ctx.user, falls eine gültige Sitzung besteht (vor dem Rate Limit, auch für öffentliche Routen). */
export const loadSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.path !== '/api/health') await resolveSession(c);
  await next();
};

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('ctx').user ?? (await resolveSession(c));
  if (!user) throw Errors.unauthorized();
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('ctx').user;
  if (!user) throw Errors.unauthorized();
  if (user.role !== 'admin') throw Errors.forbidden('Diese Funktion ist Administratoren vorbehalten.');
  await next();
};

/** Vorlagenverwaltung: Systemadministratoren und Organisationsadmins mit zugeordnetem Unternehmen. */
export const requireTemplateAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('ctx').user;
  if (!user) throw Errors.unauthorized();
  if (user.role !== 'admin' && !(user.role === 'org_admin' && user.organizationId !== null)) {
    throw Errors.forbidden('Diese Funktion ist Administratoren vorbehalten.');
  }
  await next();
};
