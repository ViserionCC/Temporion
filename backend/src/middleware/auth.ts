/** Authentifizierungs-Middleware: requireAuth setzt req.user, requireAdmin prüft die Rolle. */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AuthSource, Role } from '@azb/shared';
import { Errors } from '../errors';
import { SESSION_COOKIE, clearSessionCookie, destroySession, validateSessionToken } from '../auth/sessions';
import { decryptEmail, findUserById, roleOf } from '../services/users';

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  role: Role;
  authSource: AuthSource;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      /** sha256 der aktuellen Session (DB-Schlüssel) */
      sessionId?: string;
    }
  }
}

/** Ermittelt den angemeldeten Benutzer aus dem Session-Cookie (oder null). */
export async function resolveSession(req: Request, res: Response): Promise<AuthUser | null> {
  const token = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
  if (!token) return null;
  const session = await validateSessionToken(token);
  if (!session) {
    clearSessionCookie(res);
    return null;
  }
  const row = await findUserById(session.user_id);
  if (!row || !row.active) {
    await destroySession(session.id);
    clearSessionCookie(res);
    return null;
  }
  req.sessionId = session.id;
  req.user = {
    id: row.id,
    username: row.username,
    email: decryptEmail(row),
    role: roleOf(row),
    authSource: row.auth_source,
  };
  return req.user;
}

export const requireAuth: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
  const user = await resolveSession(req, res);
  if (!user) throw Errors.unauthorized();
  next();
};

export const requireAdmin: RequestHandler = (req: Request, _res: Response, next: NextFunction) => {
  if (!req.user) throw Errors.unauthorized();
  if (req.user.role !== 'admin') throw Errors.forbidden('Diese Funktion ist Administratoren vorbehalten.');
  next();
};
