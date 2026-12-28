/**
 * Security-Header (ersetzt helmet).
 *
 * CSP: default-src 'self'; script-src 'self' (+ Nonce für die von TanStack Start eingebetteten Skripte);
 * style-src 'self' 'unsafe-inline' – nötig, weil Recharts (SVG-Attribute/inline style) und
 * Radix UI (Positionierung von Popovern/Dropdowns per `style`-Attribut) Inline-Styles setzen.
 * Inline-Styles erlauben kein Ausführen von Skripten; das Restrisiko (CSS-Injection) ist gering,
 * da React Inhalte escaped. img-src 'self' data:, connect-src 'self' (nur eigene API),
 * frame-ancestors 'none' (Clickjacking), object-src 'none', base-uri 'self', form-action 'self'.
 * HSTS nur in production (sonst würde localhost dauerhaft auf HTTPS gezwungen).
 */
import { getConfig } from '../config';

/** Alle Sicherheits-Header als Name→Wert. `nonce` erlaubt die Inline-Skripte der HTML-Seite. */
export function securityHeaderMap(opts: { nonce?: string; production?: boolean } = {}): Record<string, string> {
  const production = opts.production ?? getConfig().NODE_ENV === 'production';
  const script = ["'self'", ...(opts.nonce ? [`'nonce-${opts.nonce}'`] : [])].join(' ');
  const csp = [
    "default-src 'self'",
    `script-src ${script}`,
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(production ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
  return {
    'Content-Security-Policy': csp,
    'Referrer-Policy': 'no-referrer',
    ...(production ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'X-DNS-Prefetch-Control': 'off',
    'X-Download-Options': 'noopen',
    'X-Permitted-Cross-Domain-Policies': 'none',
    'X-XSS-Protection': '0',
    'Origin-Agent-Cluster': '?1',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}
