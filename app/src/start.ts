import { randomBytes } from 'node:crypto';
import { createMiddleware, createStart } from '@tanstack/react-start';
import { securityHeaderMap } from '@/server/security/headers';
import { nonceStore } from '@/server/nonce';

/** Sicherheits-Header (inkl. CSP mit Nonce) für alle HTML-Seiten und statischen Antworten; /api/* setzt die Hono-App selbst. */
const securityMiddleware = createMiddleware({ type: 'request' }).server(async ({ next, request }) => {
  if (new URL(request.url).pathname.startsWith('/api/')) return next();
  const nonce = randomBytes(16).toString('base64');
  const result = await nonceStore.run({ nonce }, () => next());
  const headers = new Headers(result.response.headers);
  for (const [k, v] of Object.entries(securityHeaderMap({ nonce }))) headers.set(k, v);
  return new Response(result.response.body, { status: result.response.status, statusText: result.response.statusText, headers });
});

export const startInstance = createStart(() => ({ defaultSsr: false, requestMiddleware: [securityMiddleware] }));
