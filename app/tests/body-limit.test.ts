/**
 * Größenbegrenzung der Anfragen (`limitBody`). Regression: Honos `bodyLimit` baut für Anfragen ohne
 * Content-Length (z. B. DELETE aus dem Browser) ein neues Request-Objekt und scheiterte damit unter Nitro mit 500.
 */
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { limitBody } from '../src/server/app';

function makeApp() {
  const app = new Hono();
  app.use('*', limitBody);
  app.all('*', (c) => c.json({ ok: true }));
  return app;
}
const send = (path: string, init: RequestInit) => makeApp().request(`http://localhost${path}`, init);

describe('limitBody', () => {
  it('lässt GET und DELETE ohne Inhalt durch', async () => {
    expect((await send('/api/x', { method: 'GET' })).status).toBe(200);
    expect((await send('/api/admin/templates/abc', { method: 'DELETE' })).status).toBe(200);
  });

  it('lehnt zu große JSON-Anfragen mit 413 ab', async () => {
    const res = await send('/api/days', { method: 'POST', headers: { 'content-length': String(2 * 1024 * 1024), 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(413);
  });

  it('erlaubt größere Uploads nur auf Upload-Pfaden und lehnt sehr große ab', async () => {
    const big = String(7 * 1024 * 1024);
    expect((await send('/api/import/preview', { method: 'POST', headers: { 'content-length': big } })).status).toBe(413);
    expect((await send('/api/import/preview', { method: 'POST', headers: { 'content-length': String(3 * 1024 * 1024) }, body: 'x' })).status).toBe(200);
  });

  it('verlangt bei Chunked-Anfragen ohne Länge eine Content-Length (411)', async () => {
    const res = await send('/api/days', { method: 'POST', headers: { 'transfer-encoding': 'chunked' }, body: '{}' });
    expect(res.status).toBe(411);
  });

  it('weist ungültige Längen ab', async () => {
    expect((await send('/api/days', { method: 'POST', headers: { 'content-length': '-5' }, body: '{}' })).status).toBe(400);
  });
});
