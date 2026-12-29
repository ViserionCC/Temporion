/**
 * Rate Limiting (In-Memory, feste Zeitfenster). Antworten im Vertrags-Fehlerformat (429 RATE_LIMITED).
 *
 *  - loginLimiter:    10 Fehlversuche / 15 min je IP+Benutzername  UND  50 Fehlversuche / 15 min je IP
 *  - registerLimiter: 5 / Stunde je IP
 *  - apiLimiter:      600 / 15 min je IP (nur Anfragen ohne gültige Sitzung)
 *  - userLimiter:     600 / 15 min je angemeldetem Benutzer
 *
 * In NODE_ENV=test werden die Grenzen um Faktor 1000 angehoben; `resetRateLimits()` leert alle Zähler.
 * Voraussetzung für korrekte Client-IPs hinter Reverse Proxy: TRUST_PROXY=true.
 * Der Login-Limiter liest den Benutzernamen aus dem JSON-Body (Hono cached den Body).
 */
import type { MiddlewareHandler } from 'hono';
import type { AppContext, AppEnv } from '../http/ctx';

const isTest = () => process.env.NODE_ENV === 'test';
const stores: Array<Map<string, { count: number; resetAt: number }>> = [];

export const RATE_LIMIT_MESSAGE = 'Zu viele Anfragen. Bitte versuchen Sie es später erneut.';

/** IPv6 auf das /64-Präfix reduzieren (wie express-rate-limit ipKeyGenerator), damit ein Angreifer nicht rotiert. */
export function ipKey(ip: string | null | undefined): string {
  if (!ip) return 'unknown';
  if (!ip.includes(':') || ip.startsWith('::ffff:')) return ip.replace(/^::ffff:/, '');
  const groups = ip.split(':');
  if (ip.includes('::')) {
    const [head = '', tail = ''] = ip.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const fill = Array(Math.max(0, 8 - h.length - t.length)).fill('0');
    return [...h, ...fill, ...t].slice(0, 4).join(':') + '::/64';
  }
  return groups.slice(0, 4).join(':') + '::/64';
}

const clientKey = (c: AppContext) => ipKey(c.get('ctx').ip);

export interface LimiterOptions {
  windowMs: number;
  limit: number;
  keyGenerator?: (c: AppContext) => string | Promise<string>;
  message?: string;
  /** nur fehlgeschlagene Anfragen (Status ≥ 400) zählen */
  skipSuccessfulRequests?: boolean;
  /** Anfrage nachträglich nicht zählen (wird nach der Verarbeitung geprüft) */
  skip?: (c: AppContext) => boolean;
  /** Testmodus-Anhebung abschalten (für Tests der Limiter selbst) */
  strict?: boolean;
}

/** Fabrik für einen Limiter mit Vertrags-Fehlerformat. */
export function createLimiter(opts: LimiterOptions): MiddlewareHandler<AppEnv> {
  const store = new Map<string, { count: number; resetAt: number }>();
  stores.push(store);
  const message = opts.message ?? RATE_LIMIT_MESSAGE;
  return async (c, next) => {
    const limit = !opts.strict && isTest() ? opts.limit * 1000 : opts.limit;
    const key = await (opts.keyGenerator ?? clientKey)(c);
    const now = Date.now();
    if (store.size > 10_000) for (const [k, v] of store) if (v.resetAt <= now) store.delete(k);
    let entry = store.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + opts.windowMs };
      store.set(key, entry);
    }
    entry.count++;
    const remaining = Math.max(0, limit - entry.count);
    const resetSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    c.header('RateLimit-Policy', `${limit};w=${Math.round(opts.windowMs / 1000)}`);
    c.header('RateLimit', `limit=${limit}, remaining=${remaining}, reset=${resetSec}`);
    if (entry.count > limit) {
      c.header('Retry-After', String(resetSec));
      return c.json({ error: { code: 'RATE_LIMITED', message } }, 429);
    }
    await next();
    if ((opts.skipSuccessfulRequests && c.res.status < 400) || opts.skip?.(c)) entry.count = Math.max(0, entry.count - 1);
  };
}

async function loginKey(c: AppContext): Promise<string> {
  let user = '';
  try {
    const body = JSON.parse(await c.req.text()) as { username?: unknown };
    if (typeof body.username === 'string') user = body.username.trim().toLowerCase().slice(0, 128);
  } catch {
    // kein/ungültiger Body → nur IP
  }
  return `${clientKey(c)}|${user}`;
}

const LOGIN_MESSAGE = 'Zu viele Anmeldeversuche. Bitte warten Sie einige Minuten und versuchen Sie es erneut.';

const loginPerUser = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  keyGenerator: loginKey,
  skipSuccessfulRequests: true,
  message: LOGIN_MESSAGE,
});
const loginPerIp = createLimiter({ windowMs: 15 * 60 * 1000, limit: 50, skipSuccessfulRequests: true, message: LOGIN_MESSAGE });

/** Kombiniert: erst pro IP, dann pro IP+Benutzername. */
export const loginLimiter: MiddlewareHandler<AppEnv> = async (c, next) => {
  let inner: Response | void = undefined;
  const outer = await loginPerIp(c, async () => {
    inner = await loginPerUser(c, next);
  });
  return outer ?? inner;
};

export const registerLimiter: MiddlewareHandler<AppEnv> = createLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  message: 'Zu viele Registrierungsversuche. Bitte versuchen Sie es später erneut.',
});

/**
 * Je IP zählen nur Anfragen ohne gültige Sitzung. Angemeldete Benutzer zählen einzeln (userLimiter), damit sich
 * Kollegen hinter derselben Internetadresse (Firmennetz, VPN) nicht gegenseitig aussperren.
 */
export const apiLimiter: MiddlewareHandler<AppEnv> = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  skip: (c) => !!c.get('ctx').user,
});

/** Je angemeldetem Benutzer; läuft in requireAuth nach der Sitzungsprüfung. */
export const userLimiter: MiddlewareHandler<AppEnv> = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  keyGenerator: (c) => `user:${c.get('ctx').user?.id ?? 0}`,
});

/** Setzt alle Zähler zurück (Tests, ggf. Admin-Werkzeug). */
export async function resetRateLimits(): Promise<void> {
  for (const s of stores) s.clear();
}
