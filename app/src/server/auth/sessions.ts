/**
 * Serverseitige Sessions. Cookie azb_sid enthält 32 zufällige Byte (base64url);
 * in der DB wird nur sha256(token) gespeichert.
 * Ablauf gleitend (SESSION_TTL_HOURS), absolut max. 7 Tage ab Anmeldung.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lte, ne, or } from 'drizzle-orm';
import { deleteCookie, setCookie } from 'hono/cookie';
import { getConfig } from '../config';
import { affectedRows, db, sessions, type DbOrTx } from '../db';
import type { AppContext } from '../http/ctx';

export const SESSION_COOKIE = 'azb_sid';
export const SESSION_ABSOLUTE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
/** last_seen_at/expires_at höchstens einmal pro Minute aktualisieren */
const TOUCH_INTERVAL_MS = 60 * 1000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function ttlMs(): number {
  return getConfig().SESSION_TTL_HOURS * 60 * 60 * 1000;
}

function cookieOptions() {
  return { httpOnly: true, sameSite: 'Strict' as const, secure: getConfig().cookieSecure, path: '/' };
}

/** Legt eine neue Session an und setzt das Cookie. */
export async function createSession(c: AppContext, userId: number): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  const absoluteEnd = new Date(now.getTime() + SESSION_ABSOLUTE_MAX_MS);
  const expires = new Date(Math.min(now.getTime() + ttlMs(), absoluteEnd.getTime()));
  await db.insert(sessions).values({
    id: hashToken(token),
    userId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: expires,
    ip: c.get('ctx').ip,
  });
  // Cookie lebt bis zum absoluten Maximum; der Server erzwingt den gleitenden Ablauf.
  setCookie(c, SESSION_COOKIE, token, { ...cookieOptions(), expires: absoluteEnd });
}

export function clearSessionCookie(c: AppContext): void {
  deleteCookie(c, SESSION_COOKIE, cookieOptions());
}

export interface SessionRow {
  id: string;
  userId: number;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
}

/**
 * Prüft ein Session-Token. Liefert die Session oder null (abgelaufen/unbekannt).
 * Verlängert den gleitenden Ablauf.
 */
export async function validateSessionToken(token: string): Promise<SessionRow | null> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const id = hashToken(token);
  const [row] = await db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
  if (!row) return null;
  const now = Date.now();
  const created = new Date(row.createdAt).getTime();
  const absoluteEnd = created + SESSION_ABSOLUTE_MAX_MS;
  if (new Date(row.expiresAt).getTime() <= now || absoluteEnd <= now) {
    await db.delete(sessions).where(eq(sessions.id, id));
    return null;
  }
  if (now - new Date(row.lastSeenAt).getTime() > TOUCH_INTERVAL_MS) {
    const expires = new Date(Math.min(now + ttlMs(), absoluteEnd));
    await db.update(sessions).set({ lastSeenAt: new Date(now), expiresAt: expires }).where(eq(sessions.id, id));
  }
  return row;
}

export async function destroySession(sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

/** Löscht alle Sessions eines Benutzers (optional außer einer). */
export async function destroyUserSessions(userId: number, exceptSessionId?: string, trx?: DbOrTx): Promise<void> {
  const cond = exceptSessionId ? and(eq(sessions.userId, userId), ne(sessions.id, exceptSessionId)) : eq(sessions.userId, userId);
  await (trx ?? db).delete(sessions).where(cond);
}

/** Entfernt abgelaufene Sessions (periodisch vom Server aufgerufen). */
export async function purgeExpiredSessions(): Promise<number> {
  const now = new Date();
  const absoluteCutoff = new Date(now.getTime() - SESSION_ABSOLUTE_MAX_MS);
  const res = await db.delete(sessions).where(or(lte(sessions.expiresAt, now), lte(sessions.createdAt, absoluteCutoff)));
  return affectedRows(res);
}
