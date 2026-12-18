/**
 * Express-App-Factory (für Server und supertest).
 * Reihenfolge: trust proxy → Security-Header → Request-Logging → JSON → Cookies → Rate-Limit →
 * CSRF (/api) → Router → 404 (/api) → SPA (production) → Fehlerbehandlung.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express, { Router, type Express } from 'express';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import { getConfig } from './config';
import { logger } from './logger';
import { securityHeaders } from './security/headers';
import { apiLimiter } from './security/rateLimit';
import { csrfProtection } from './security/csrf';
import { requireAdmin, requireAuth } from './middleware/auth';
import { apiNotFound, errorHandler } from './middleware/error';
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

export function createApp(): Express {
  const config = getConfig();
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY ? 1 : false);

  app.use(securityHeaders);
  app.use(
    pinoHttp({
      logger,
      // Keine Bodies, keine Query-Strings (können Datumswerte enthalten), keine Cookies
      serializers: {
        req: (req: { method: string; url: string; id: unknown }) => ({
          id: req.id,
          method: req.method,
          path: String(req.url).split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      autoLogging: { ignore: (req) => req.url === '/api/health' },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
    }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  const api = Router();
  api.use(apiLimiter);
  api.use(csrfProtection);

  api.get('/health', (_req, res) => {
    res.json({ ok: true });
  });
  api.use('/auth', authRouter);
  api.use('/branding', brandingPublicRouter);
  api.use('/profile', requireAuth, profileRouter);
  api.use('/settings', requireAuth, settingsRouter);
  api.use('/days', requireAuth, daysRouter);
  api.use('/dashboard', requireAuth, dashboardRouter);
  api.use('/export', requireAuth, exportRouter);
  api.use('/import', requireAuth, importRouter);
  api.use('/keys', requireAuth, keysRouter);
  api.use('/templates', requireAuth, templatesRouter);
  api.use('/features', requireAuth, featuresRouter);
  api.use('/admin/templates', requireAuth, requireAdmin, templatesAdminRouter);
  api.use('/admin/branding', requireAuth, requireAdmin, brandingAdminRouter);
  api.use('/admin/ldap', requireAuth, requireAdmin, ldapAdminRouter);
  api.use('/admin', requireAuth, requireAdmin, adminRouter);
  api.use(apiNotFound);

  app.use('/api', api);

  if (config.NODE_ENV === 'production') {
    const dist = resolve(config.projectRoot, 'frontend', 'dist');
    const indexHtml = resolve(dist, 'index.html');
    if (existsSync(indexHtml)) {
      app.use(express.static(dist, { index: false, maxAge: '1h', setHeaders: (res, path) => {
        if (/[\\/]assets[\\/]/.test(path)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } }));
      // SPA-Fallback für alle Nicht-API-GET-Anfragen
      app.use((req, res, next) => {
        if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api')) return next();
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexHtml);
      });
    } else {
      logger.warn('frontend/dist/index.html nicht gefunden – Frontend wird nicht ausgeliefert (npm run build)');
    }
  }

  app.use(errorHandler);
  return app;
}
