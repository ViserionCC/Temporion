/**
 * Security-Header (ersetzt helmet).
 *
 * CSP: default-src 'self'; script-src 'self' (+ Nonce für die von TanStack Start eingebetteten Skripte);
 * style-src 'self' 'unsafe-inline' – nötig, weil Recharts (SVG-Attribute/inline style) und
 * Radix UI (Positionierung von Popovern/Dropdowns per `style`-Attribut) Inline-Styles setzen.
 * Inline-Styles erlauben kein Ausführen von Skripten; das Restrisiko (CSS-Injection) ist gering,
 * da React Inhalte escaped. img-src 'self' data:, connect-src 'self' (nur eigene API),
 * frame-ancestors 'none' (Clickjacking), object-src 'none', base-uri 'self', form-action 'self'.
 * HSTS und `upgrade-insecure-requests` nur in production **und** wenn APP_ORIGIN mit https beginnt: Läuft die App
 * bewusst über http (z. B. im LAN ohne Proxy), würde der Browser sonst Skripte und API-Aufrufe auf https umschreiben
 * und eine leere Seite zeigen; HSTS würde den Host dauerhaft auf https zwingen.
 */
import { getConfig } from '../config';

/** Alle Sicherheits-Header als Name→Wert. `nonce` erlaubt die Inline-Skripte der HTML-Seite. */
export function securityHeaderMap(opts: { nonce?: string; production?: boolean; https?: boolean } = {}): Record<string, string> {
  const config = getConfig();
  const production = opts.production ?? config.NODE_ENV === 'production';
  const strictTransport = production && (opts.https ?? /^https:/i.test(config.APP_ORIGIN));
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
    ...(strictTransport ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
  return {
    'Content-Security-Policy': csp,
    'Referrer-Policy': 'no-referrer',
    ...(strictTransport ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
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
