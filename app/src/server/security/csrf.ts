/**
 * CSRF-Schutz (Vertrag Abschnitt 3): Double-Submit-Token + Origin/Referer-Prüfung.
 *
 *  - `issueCsrfToken` setzt Cookie `azb_csrf` (nicht HttpOnly, SameSite=Strict) und liefert den Wert.
 *  - `csrfProtection` prüft bei POST/PUT/PATCH/DELETE:
 *      1. Origin (bzw. ersatzweise Referer) muss APP_ORIGIN oder die eigene Host-Origin sein.
 *         Fehlen beide Header (z. B. Nicht-Browser-Clients), entscheidet allein das Token.
 *      2. Header `X-CSRF-Token` muss konstantzeitig gleich dem Cookie `azb_csrf` sein.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { getConfig } from '../config';
import { AppError } from '../errors';
import type { AppContext, AppEnv } from '../http/ctx';

export const CSRF_COOKIE = 'azb_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 Byte base64url
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function csrfError(): AppError {
  return new AppError(403, 'CSRF_INVALID', 'Sicherheitstoken ungültig. Bitte Seite neu laden.');
}

/** Setzt (bzw. bestätigt) das CSRF-Cookie und gibt das Token zurück. Ein gültiges vorhandenes Token
 *  wird wiederverwendet, damit mehrere offene Tabs nicht gegenseitig ihre Tokens ungültig machen. */
export function issueCsrfToken(c: AppContext): string {
  const existing = getCookie(c, CSRF_COOKIE);
  const token = existing && TOKEN_PATTERN.test(existing) ? existing : randomBytes(32).toString('base64url');
  setCookie(c, CSRF_COOKIE, token, {
    httpOnly: false,
    sameSite: 'Strict',
    secure: getConfig().cookieSecure,
    path: '/',
  });
  return token;
}

function normalizeOrigin(value: string): string | null {
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Erlaubte Origins: APP_ORIGIN (kommagetrennt möglich) und die eigene Host-Origin. */
export function allowedOrigins(c: AppContext): Set<string> {
  const set = new Set<string>();
  for (const o of getConfig().APP_ORIGIN.split(',')) {
    const n = normalizeOrigin(o.trim());
    if (n) set.add(n);
  }
  const host = c.req.header('host');
  if (host) {
    // Hinter einem vertrauenswürdigen Proxy zählt X-Forwarded-Proto (wie Express "trust proxy")
    const forwarded = getConfig().TRUST_PROXY ? c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() : undefined;
    const protocol = forwarded === 'https' || forwarded === 'http' ? forwarded : new URL(c.req.url).protocol.replace(':', '');
    const own = normalizeOrigin(`${protocol}://${host}`);
    if (own) set.add(own);
  }
  return set;
}

/** Prüft Origin bzw. Referer. Gibt false zurück, wenn ein vorhandener Header nicht passt. */
export function checkOrigin(c: AppContext): boolean {
  const origin = c.req.header('origin');
  if (origin !== undefined) {
    if (origin === 'null') return false;
    const n = normalizeOrigin(origin);
    return n !== null && allowedOrigins(c).has(n);
  }
  const referer = c.req.header('referer');
  if (referer !== undefined) {
    const n = normalizeOrigin(referer);
    return n !== null && allowedOrigins(c).has(n);
  }
  return true;
}

function tokensEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) {
    timingSafeEqual(ba, ba); // gleichmäßiger Zeitaufwand
    return false;
  }
  return timingSafeEqual(ba, bb);
}

export const csrfProtection: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (SAFE_METHODS.has(c.req.method.toUpperCase())) return next();
  if (!checkOrigin(c)) throw csrfError();
  const header = c.req.header(CSRF_HEADER);
  const cookie = getCookie(c, CSRF_COOKIE);
  if (!header || !cookie || !TOKEN_PATTERN.test(cookie) || !tokensEqual(header, cookie)) throw csrfError();
  return next();
};
