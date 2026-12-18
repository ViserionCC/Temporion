/**
 * Rate Limiting (express-rate-limit v8). Antworten im Vertrags-Fehlerformat (429 RATE_LIMITED).
 *
 *  - loginLimiter:    10 Fehlversuche / 15 min je IP+Benutzername  UND  50 Anfragen / 15 min je IP
 *  - registerLimiter: 5 / Stunde je IP
 *  - apiLimiter:      600 / 15 min je IP
 *
 * In NODE_ENV=test werden die Grenzen um Faktor 1000 angehoben; `resetRateLimits()` leert alle Zähler.
 * Voraussetzung für korrekte Client-IPs hinter Reverse Proxy: TRUST_PROXY=true (app.set('trust proxy', 1)).
 * Der Login-Limiter liest `req.body.username` ⇒ nach express.json() einhängen.
 */
import type { Request, RequestHandler } from 'express';
import { MemoryStore, ipKeyGenerator, rateLimit } from 'express-rate-limit';

const isTest = () => process.env.NODE_ENV === 'test';
const stores: MemoryStore[] = [];

export const RATE_LIMIT_MESSAGE = 'Zu viele Anfragen. Bitte versuchen Sie es später erneut.';

function clientIp(req: Request): string {
  return ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? 'unknown');
}

export interface LimiterOptions {
  windowMs: number;
  limit: number;
  keyGenerator?: (req: Request) => string;
  message?: string;
  /** nur fehlgeschlagene Anfragen (Status ≥ 400) zählen */
  skipSuccessfulRequests?: boolean;
  /** Testmodus-Anhebung abschalten (für Tests der Limiter selbst) */
  strict?: boolean;
}

/** Fabrik für einen Limiter mit Vertrags-Fehlerformat. */
export function createLimiter(opts: LimiterOptions): RequestHandler {
  const store = new MemoryStore();
  stores.push(store);
  const message = opts.message ?? RATE_LIMIT_MESSAGE;
  return rateLimit({
    windowMs: opts.windowMs,
    limit: !opts.strict && isTest() ? opts.limit * 1000 : opts.limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store,
    skipSuccessfulRequests: opts.skipSuccessfulRequests ?? false,
    keyGenerator: opts.keyGenerator ?? clientIp,
    handler: (_req, res, _next, options) => {
      res.status(options.statusCode).json({ error: { code: 'RATE_LIMITED', message } });
    },
  });
}

function loginKey(req: Request): string {
  const body = (req.body ?? {}) as { username?: unknown };
  const user = typeof body.username === 'string' ? body.username.trim().toLowerCase().slice(0, 128) : '';
  return `${clientIp(req)}|${user}`;
}

const LOGIN_MESSAGE = 'Zu viele Anmeldeversuche. Bitte warten Sie einige Minuten und versuchen Sie es erneut.';

const loginPerUser = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  keyGenerator: loginKey,
  skipSuccessfulRequests: true,
  message: LOGIN_MESSAGE,
});
const loginPerIp = createLimiter({ windowMs: 15 * 60 * 1000, limit: 50, message: LOGIN_MESSAGE });

/** Kombiniert: erst pro IP, dann pro IP+Benutzername. */
export const loginLimiter: RequestHandler = (req, res, next) => {
  loginPerIp(req, res, (err?: unknown) => {
    if (err) return next(err);
    loginPerUser(req, res, next);
  });
};

export const registerLimiter: RequestHandler = createLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  message: 'Zu viele Registrierungsversuche. Bitte versuchen Sie es später erneut.',
});

export const apiLimiter: RequestHandler = createLimiter({ windowMs: 15 * 60 * 1000, limit: 600 });

/** Setzt alle Zähler zurück (Tests, ggf. Admin-Werkzeug). */
export async function resetRateLimits(): Promise<void> {
  await Promise.all(stores.map((s) => s.resetAll()));
}
