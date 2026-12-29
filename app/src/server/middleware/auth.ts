/** Authentifizierungs-Middleware: requireAuth setzt ctx.user, requireAdmin prüft die Rolle. */
import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { Errors } from '../errors';
import { SESSION_COOKIE, clearSessionCookie, destroySession, validateSessionToken } from '../auth/sessions';
import type { AppContext, AppEnv, AuthUser } from '../http/ctx';
import { userLimiter } from '../security/rateLimit';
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
  };
  return ctx.user;
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  // Hono trifft bei '/pfad' auch '/pfad/*': Sitzung und Limit nur einmal je Anfrage prüfen
  if (c.get('ctx').user) return next();
  const user = await resolveSession(c);
  if (!user) throw Errors.unauthorized();
  return userLimiter(c, next);
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('ctx').user;
  if (!user) throw Errors.unauthorized();
  if (user.role !== 'admin') throw Errors.forbidden('Diese Funktion ist Administratoren vorbehalten.');
  await next();
};
