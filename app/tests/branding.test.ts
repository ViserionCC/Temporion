/** Erscheinungsbild: öffentliche Abfrage, Admin-Änderung, Logo-Prüfung. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RequestListener } from 'node:http';
import { closeDb, db } from '../src/server/db';
import { raw } from './rawdb';
import { Client, ORIGIN, createUser, makeApp, resetDatabase, setupAdmin } from './helpers';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==', 'base64');
let app: RequestListener;
let admin: Client;
let user: Client;

async function postLogo(c: Client, buf: Buffer, name = 'logo.png') {
  const csrf = await c.ensureCsrf();
  return c.agent.post('/api/admin/branding/logo').set('Origin', ORIGIN).set('X-CSRF-Token', csrf).attach('file', buf, name);
}

beforeAll(async () => {
  await resetDatabase();
  app = makeApp();
  admin = await setupAdmin(app, 'admin');
  user = await createUser(app, admin, 'anna');
});
afterAll(async () => { await closeDb(); });

describe('Branding', () => {
  it('ist ohne Anmeldung lesbar und anfangs leer', async () => {
    const anon = new Client(app);
    const r = await anon.get('/api/branding');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ accentColor: null, appName: 'Temporion', hasLogo: false, logoVersion: 0 });
    expect((await anon.get('/api/branding/logo')).status).toBe(404);
  });

  it('nur Administratoren dürfen ändern', async () => {
    expect((await user.put('/api/admin/branding', { accentColor: '#112233' })).status).toBe(403);
    expect((await postLogo(user, PNG)).status).toBe(403);
    expect((await new Client(app).put('/api/admin/branding', { accentColor: '#112233' })).status).toBe(401);
  });

  it('Akzentfarbe: gültig speichern, ungültig ablehnen, zurücksetzen', async () => {
    expect((await admin.put('/api/admin/branding', { accentColor: '#AA33CC' })).body.accentColor).toBe('#aa33cc');
    expect((await admin.put('/api/admin/branding', { accentColor: 'red' })).status).toBe(400);
    expect((await admin.put('/api/admin/branding', { accentColor: 'url(javascript:1)' })).status).toBe(400);
    expect((await admin.put('/api/admin/branding', { accentColor: null })).body.accentColor).toBeNull();
  });

  it('Name: ändern, Standard, Rechte und ungültige Werte', async () => {
    expect((await user.put('/api/admin/branding/name', { appName: 'X' })).status).toBe(403);
    expect((await new Client(app).put('/api/admin/branding/name', { appName: 'X' })).status).toBe(401);
    expect((await admin.put('/api/admin/branding/name', { appName: '  Zeitwerk  ' })).body.appName).toBe('Zeitwerk');
    expect((await new Client(app).get('/api/branding')).body.appName).toBe('Zeitwerk'); // öffentlich lesbar (Login-Seite)
    expect((await admin.put('/api/admin/branding/name', { appName: 'x'.repeat(41) })).status).toBe(400);
    expect((await admin.put('/api/admin/branding/name', { appName: '<img src=x>' })).status).toBe(400);
    expect((await admin.put('/api/admin/branding/name', { appName: 5 })).status).toBe(400);
    expect((await admin.put('/api/admin/branding/name', { appName: null })).body.appName).toBe('Temporion');
    expect((await admin.put('/api/admin/branding/name', { appName: '   ' })).body.appName).toBe('Temporion');
  });

  it('Logo: PNG wird angenommen und mit sicheren Headern ausgeliefert', async () => {
    const up = await postLogo(admin, PNG);
    expect(up.status).toBe(200);
    expect(up.body.hasLogo).toBe(true);
    const logo = await new Client(app).agent.get('/api/branding/logo').set('Origin', ORIGIN);
    expect(logo.status).toBe(200);
    expect(logo.headers['content-type']).toMatch(/image\/png/);
    expect(logo.headers['x-content-type-options']).toBe('nosniff');
    expect(logo.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('Logo: SVG, getarnte Dateien und zu große Dateien werden abgelehnt', async () => {
    expect((await postLogo(admin, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'logo.png')).status).toBe(400);
    expect((await postLogo(admin, Buffer.from('<html><script>1</script></html>'), 'x.png')).status).toBe(400);
    expect((await postLogo(admin, Buffer.concat([PNG, Buffer.alloc(600 * 1024)]))).status).toBe(400);
  });

  it('Logo entfernen', async () => {
    const r = await admin.delete('/api/admin/branding/logo');
    expect(r.body.hasLogo).toBe(false);
    expect((await new Client(app).get('/api/branding/logo')).status).toBe(404);
  });
});
