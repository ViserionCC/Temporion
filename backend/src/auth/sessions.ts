/**
 * Serverseitige Sessions. Cookie azb_sid enthält 32 zufällige Byte (base64url);
 * in der DB wird nur sha256(token) gespeichert.
 * Ablauf gleitend (SESSION_TTL_HOURS), absolut max. 7 Tage ab Anmeldung.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';
import type { Knex } from 'knex';
import { getConfig } from '../config';
import { db, tbl } from '../db/knex';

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

function cookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: getConfig().cookieSecure,
    path: '/',
  };
}

export function clientIp(req: Request): string | null {
  const ip = req.ip ?? req.socket?.remoteAddress ?? null;
  return ip ? ip.slice(0, 45) : null;
}

/** Legt eine neue Session an und setzt das Cookie. */
export async function createSession(req: Request, res: Response, userId: number): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  const absoluteEnd = new Date(now.getTime() + SESSION_ABSOLUTE_MAX_MS);
  const expires = new Date(Math.min(now.getTime() + ttlMs(), absoluteEnd.getTime()));
  await db(tbl('sessions')).insert({
    id: hashToken(token),
    user_id: userId,
    created_at: now,
    last_seen_at: now,
    expires_at: expires,
    ip: clientIp(req),
  });
  // Cookie lebt bis zum absoluten Maximum; der Server erzwingt den gleitenden Ablauf.
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions(), expires: absoluteEnd });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, cookieOptions());
}

export interface SessionRow {
  id: string;
  user_id: number;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
}

/**
 * Prüft ein Session-Token. Liefert die Session oder null (abgelaufen/unbekannt).
 * Verlängert den gleitenden Ablauf.
 */
export async function validateSessionToken(token: string): Promise<SessionRow | null> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const id = hashToken(token);
  const row = (await db(tbl('sessions')).where({ id }).first()) as SessionRow | undefined;
  if (!row) return null;
  const now = Date.now();
  const created = new Date(row.created_at).getTime();
  const absoluteEnd = created + SESSION_ABSOLUTE_MAX_MS;
  if (new Date(row.expires_at).getTime() <= now || absoluteEnd <= now) {
    await db(tbl('sessions')).where({ id }).delete();
    return null;
  }
  if (now - new Date(row.last_seen_at).getTime() > TOUCH_INTERVAL_MS) {
    const expires = new Date(Math.min(now + ttlMs(), absoluteEnd));
    await db(tbl('sessions')).where({ id }).update({ last_seen_at: new Date(now), expires_at: expires });
  }
  return row;
}

export async function destroySession(sessionId: string): Promise<void> {
  await db(tbl('sessions')).where({ id: sessionId }).delete();
}

/** Löscht alle Sessions eines Benutzers (optional außer einer). */
export async function destroyUserSessions(userId: number, exceptSessionId?: string, trx?: Knex.Transaction): Promise<void> {
  const q = (trx ?? db)(tbl('sessions')).where({ user_id: userId });
  if (exceptSessionId) q.whereNot({ id: exceptSessionId });
  await q.delete();
}

/** Entfernt abgelaufene Sessions (periodisch vom Server aufgerufen). */
export async function purgeExpiredSessions(): Promise<number> {
  const now = new Date();
  const absoluteCutoff = new Date(now.getTime() - SESSION_ABSOLUTE_MAX_MS);
  return db(tbl('sessions')).where('expires_at', '<=', now).orWhere('created_at', '<=', absoluteCutoff).delete();
}
