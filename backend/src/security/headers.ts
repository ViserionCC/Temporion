/**
 * Security-Header via helmet.
 *
 * CSP: default-src 'self'; script-src 'self' (keine Inline-Skripte, kein eval);
 * style-src 'self' 'unsafe-inline' – nötig, weil Recharts (SVG-Attribute/inline style) und
 * Radix UI (Positionierung von Popovern/Dropdowns per `style`-Attribut) Inline-Styles setzen.
 * Inline-Styles erlauben kein Ausführen von Skripten; das Restrisiko (CSS-Injection) ist gering,
 * da React Inhalte escaped. img-src 'self' data: (Icons/Data-URIs), connect-src 'self' (nur eigene API),
 * frame-ancestors 'none' (Clickjacking), object-src 'none', base-uri 'self', form-action 'self'.
 * HSTS nur in production (sonst würde localhost dauerhaft auf HTTPS gezwungen).
 */
import type { RequestHandler } from 'express';
import helmet from 'helmet';
import { getConfig } from '../config';

export function buildHelmet(production: boolean): RequestHandler {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'script-src-attr': ["'none'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:'],
        'font-src': ["'self'", 'data:'],
        'connect-src': ["'self'"],
        'frame-ancestors': ["'none'"],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        ...(production ? { 'upgrade-insecure-requests': [] } : {}),
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: production ? { maxAge: 31536000, includeSubDomains: true } : false,
    frameguard: { action: 'deny' },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });
}

let instance: RequestHandler | null = null;

/** Lazy, damit die Konfiguration erst beim ersten Request gelesen wird. */
export const securityHeaders: RequestHandler = (req, res, next) => {
  instance ??= buildHelmet(getConfig().NODE_ENV === 'production');
  instance(req, res, next);
};
