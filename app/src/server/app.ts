/**
 * Hono-App der REST-API (/api/*). Läuft in TanStack Start (Server-Route `api.$`) und in den Tests.
 * Reihenfolge: Kontext/Header/Logging → Body-Limit → Sitzung → Rate-Limit → CSRF → Router → 404 → Fehlerbehandlung.
 */
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { getConfig } from './config';
import { logger } from './logger';
import { securityHeaderMap } from './security/headers';
import { apiLimiter } from './security/rateLimit';
import { csrfProtection } from './security/csrf';
import { loadSession, requireAdmin, requireAuth, requireTemplateAdmin } from './middleware/auth';
import { apiNotFound, errorHandler } from './middleware/error';
import { resolveClientIp, type AppEnv } from './http/ctx';
import { authRouter } from './routes/auth';
import { profileRouter } from './routes/profile';
import { settingsRouter } from './routes/settings';
import { daysRouter } from './routes/days';
import { dashboardRouter } from './routes/dashboard';
import { adminRouter } from './routes/admin';
import { exportRouter } from './routes/export';
import { importRouter } from './routes/import';
import { keysRouter } from './routes/keys';
import { templatesAdminRouter, templatesRouter } from './routes/templates';
import { featuresRouter } from './routes/features';
import { brandingAdminRouter, brandingPublicRouter } from './routes/branding';
import { ldapAdminRouter } from './ldap/index';
import './validation'; // zod-Locale (deutsch) global setzen

const JSON_LIMIT = 1024 * 1024;
const UPLOAD_LIMIT = 6 * 1024 * 1024; // 5 MB Datei + multipart-Overhead
const UPLOAD_PATHS = [/^\/api\/import\/preview$/, /^\/api\/admin\/templates$/, /^\/api\/admin\/branding\/logo$/];

const tooLarge = (c: Context) => c.json({ error: { code: 'VALIDATION_ERROR', message: 'Die Anfrage ist zu groß.' } }, 413);

/**
 * Größenbegrenzung über den Header `Content-Length` (Node liest genau so viele Bytes). Bewusst nicht Honos
 * `bodyLimit`: Es baut für Anfragen ohne Content-Length (z. B. `DELETE` aus dem Browser) ein neues `Request`
 * aus dem Request-Objekt des Servers, was unter Nitro fehlschlägt. Chunked-Uploads ohne Länge werden abgelehnt,
 * damit nie unbegrenzt gelesen wird.
 */
export const limitBody: MiddlewareHandler = async (c, next) => {
  const method = c.req.method;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
  const max = UPLOAD_PATHS.some((re) => re.test(c.req.path)) ? UPLOAD_LIMIT : JSON_LIMIT;
  const raw = c.req.header('content-length');
  if (raw === undefined) {
    if (c.req.header('transfer-encoding')) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Die Anfrage muss ihre Länge angeben (Content-Length).' } }, 411);
    }
    return next(); // kein Inhalt
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Ungültige Inhaltslänge.' } }, 400);
  if (n > max) return tooLarge(c);
  return next();
};

export function createApp(): Hono<AppEnv> {
  getConfig();
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();

  // Kontext (Client-IP) + Sicherheits-Header + Request-Logging (ohne Bodies, Query-Strings, Cookies)
  api.use('*', async (c, next) => {
    c.set('ctx', { ip: resolveClientIp(c.req.raw.headers, c.env?.remoteIp) });
    await next();
    // Eigene Header einer Route (z. B. CSP des Logos) nicht überschreiben
    for (const [k, v] of Object.entries(securityHeaderMap())) if (!c.res.headers.has(k)) c.header(k, v);
    if (c.req.path !== '/api/health') {
      const status = c.res.status;
      const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
      logger[level]({ method: c.req.method, path: c.req.path, status }, 'request');
    }
  });
  api.use('*', limitBody);
  api.use('*', loadSession);
  api.use('*', apiLimiter);
  api.use('*', csrfProtection);

  api.get('/health', (c) => c.json({ ok: true }));
  api.route('/auth', authRouter);
  api.route('/branding', brandingPublicRouter);

  for (const [path, router] of [
    ['/profile', profileRouter],
    ['/settings', settingsRouter],
    ['/days', daysRouter],
    ['/dashboard', dashboardRouter],
    ['/export', exportRouter],
    ['/import', importRouter],
    ['/keys', keysRouter],
    ['/templates', templatesRouter],
    ['/features', featuresRouter],
  ] as const) {
    api.use(path, requireAuth);
    api.use(`${path}/*`, requireAuth);
    api.route(path, router);
  }

  // Alles unter /admin ist Systemadministratoren vorbehalten; einzige Ausnahme ist die Vorlagenverwaltung.
  const adminGuard: MiddlewareHandler<AppEnv> = (c, next) =>
    (/^\/api\/admin\/templates(\/|$)/.test(c.req.path) ? requireTemplateAdmin : requireAdmin)(c, next);
  api.use('/admin', requireAuth, adminGuard);
  api.use('/admin/*', requireAuth, adminGuard);
  api.route('/admin/templates', templatesAdminRouter);
  api.route('/admin/branding', brandingAdminRouter);
  api.route('/admin/ldap', ldapAdminRouter);
  api.route('/admin', adminRouter);

  api.notFound(apiNotFound);
  api.onError(errorHandler);
  app.route('/api', api);
  app.notFound(apiNotFound);
  app.onError(errorHandler);
  return app;
}
