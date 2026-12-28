import { createFileRoute } from '@tanstack/react-router';
import type { Hono } from 'hono';
import type { AppEnv } from '@/server/http/ctx';

/** REST-API: alle /api/*-Anfragen gehen an die Hono-App (Verträge siehe docs/ARCHITECTURE.md). */
let app: Hono<AppEnv> | undefined;

const handle = async ({ request }: { request: Request }): Promise<Response> => {
  const [{ ensureStarted }, { createApp }] = await Promise.all([import('@/server/startup'), import('@/server/app')]);
  try {
    await ensureStarted();
  } catch {
    return Response.json({ error: { code: 'INTERNAL', message: 'Der Server ist noch nicht bereit. Bitte gleich erneut versuchen.' } }, { status: 503 });
  }
  app ??= createApp();
  const r = request as Request & { ip?: string; runtime?: { node?: { req?: { socket?: { remoteAddress?: string } } } } };
  const remoteIp = r.ip ?? r.runtime?.node?.req?.socket?.remoteAddress;
  return app.fetch(request, { remoteIp });
};

export const Route = createFileRoute('/api/$')({
  server: { handlers: { GET: handle, POST: handle, PUT: handle, PATCH: handle, DELETE: handle } },
});
