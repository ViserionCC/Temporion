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
import type { Request, RequestHandler, Response } from 'express';
import { getConfig } from '../config';
import { AppError } from '../errors';

export const CSRF_COOKIE = 'azb_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 Byte base64url
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function csrfError(): AppError {
  return new AppError(403, 'CSRF_INVALID', 'Sicherheitstoken ungültig. Bitte Seite neu laden.');
}

/** Liest ein Cookie – über cookie-parser (`req.cookies`) oder direkt aus dem Header. */
function readCookie(req: Request, name: string): string | undefined {
  const parsed = (req as Request & { cookies?: Record<string, unknown> }).cookies;
  const v = parsed?.[name];
  if (typeof v === 'string') return v;
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** Setzt (bzw. bestätigt) das CSRF-Cookie und gibt das Token zurück. Ein gültiges vorhandenes Token
 *  wird wiederverwendet, damit mehrere offene Tabs nicht gegenseitig ihre Tokens ungültig machen. */
export function issueCsrfToken(req: Request, res: Response): string {
  const existing = readCookie(req, CSRF_COOKIE);
  const token = existing && TOKEN_PATTERN.test(existing) ? existing : randomBytes(32).toString('base64url');
  res.cookie(CSRF_COOKIE, token, {
    httpOnly: false,
    sameSite: 'strict',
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
export function allowedOrigins(req: Request): Set<string> {
  const set = new Set<string>();
  for (const o of getConfig().APP_ORIGIN.split(',')) {
    const n = normalizeOrigin(o.trim());
    if (n) set.add(n);
  }
  const host = req.get('host');
  if (host) {
    const own = normalizeOrigin(`${req.protocol}://${host}`);
    if (own) set.add(own);
  }
  return set;
}

/** Prüft Origin bzw. Referer. Gibt false zurück, wenn ein vorhandener Header nicht passt. */
export function checkOrigin(req: Request): boolean {
  const origin = req.get('origin');
  if (origin !== undefined) {
    if (origin === 'null') return false;
    const n = normalizeOrigin(origin);
    return n !== null && allowedOrigins(req).has(n);
  }
  const referer = req.get('referer');
  if (referer !== undefined) {
    const n = normalizeOrigin(referer);
    return n !== null && allowedOrigins(req).has(n);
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

export const csrfProtection: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return next();
  if (!checkOrigin(req)) return next(csrfError());
  const header = req.get(CSRF_HEADER);
  const cookie = readCookie(req, CSRF_COOKIE);
  if (!header || !cookie || !TOKEN_PATTERN.test(cookie) || !tokensEqual(header, cookie)) return next(csrfError());
  next();
};
