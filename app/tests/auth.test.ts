import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RequestListener } from 'node:http';
import { closeDb, db, tbl } from '../src/server/db';
import { raw } from './rawdb';
import { Client, ORIGIN, PASSWORD, makeApp, resetDatabase, setupAdmin } from './helpers';

let app: RequestListener;

beforeAll(async () => {
  await resetDatabase();
  app = makeApp();
});

afterAll(async () => {
  await closeDb();
});

describe('Erstregistrierung (parallel)', () => {
  it('erzeugt bei 10 gleichzeitigen Registrierungen genau einen Admin', async () => {
    const clients = Array.from({ length: 10 }, () => new Client(app));
    await Promise.all(clients.map((c) => c.ensureCsrf()));
    const results = await Promise.all(clients.map((c, i) => c.register(`parallel${i}`)));
    const created = results.filter((r) => r.status === 201);
    expect(created).toHaveLength(1);
    expect(created[0].body.user.role).toBe('admin');
    for (const r of results.filter((x) => x.status !== 201)) {
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('REGISTRATION_DISABLED');
    }
    const admins = await raw(tbl('users')).where({ role_id: 1 });
    expect(admins).toHaveLength(1);
    const s = await raw(tbl('app_settings')).where({ id: 1 }).first();
    expect(Boolean(s.admin_initialized)).toBe(true);
    expect(Boolean(s.registration_enabled)).toBe(false);
  });
});

describe('Registrierung & Login', () => {
  let admin: Client;
  let adminName: string;

  beforeAll(async () => {
    await resetDatabase();
    app = makeApp();
    admin = await setupAdmin(app, 'chefin');
    adminName = 'chefin';
  });

  it('erster Benutzer ist Admin, Status meldet Setup abgeschlossen', async () => {
    expect(admin.user?.role).toBe('admin');
    const st = await new Client(app).get('/api/auth/status');
    expect(st.status).toBe(200);
    expect(st.body).toMatchObject({ setupRequired: false, registrationEnabled: false });
  });

  it('Registrierung ist nach dem ersten Admin deaktiviert', async () => {
    const res = await new Client(app).register('zweiter');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('REGISTRATION_DISABLED');
  });

  it('zweiter Benutzer wird "user", wenn der Admin die Registrierung aktiviert', async () => {
    const on = await admin.put('/api/admin/system', { registrationEnabled: true });
    expect(on.status).toBe(200);
    const c = new Client(app);
    const res = await c.register('zweiter');
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ username: 'zweiter', role: 'user', authSource: 'local', email: 'zweiter@example.test' });
    // eingeloggt
    const me = await c.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.username).toBe('zweiter');
    await admin.put('/api/admin/system', { registrationEnabled: false });
  });

  it('doppelter Benutzername (case-insensitiv) und doppelte E-Mail ⇒ 409', async () => {
    await admin.put('/api/admin/system', { registrationEnabled: true });
    const r1 = await new Client(app).register('ZWEITER', 'neu@example.test');
    expect(r1.status).toBe(409);
    const r2 = await new Client(app).register('dritter', 'Zweiter@Example.test');
    expect(r2.status).toBe(409);
    await admin.put('/api/admin/system', { registrationEnabled: false });
  });

  it('Validierung: schwaches Passwort, Passwort-Bestätigung, ungültige E-Mail', async () => {
    await admin.put('/api/admin/system', { registrationEnabled: true });
    const c = new Client(app);
    const weak = await c.post('/api/auth/register', { username: 'xyz', email: 'xyz@example.test', password: 'abc', passwordConfirm: 'abc' });
    expect(weak.status).toBe(400);
    expect(weak.body.error.code).toBe('VALIDATION_ERROR');
    const mismatch = await c.post('/api/auth/register', { username: 'xyz', email: 'xyz@example.test', password: PASSWORD, passwordConfirm: PASSWORD + 'x' });
    expect(mismatch.status).toBe(400);
    const mail = await c.post('/api/auth/register', { username: 'xyz', email: 'kein-mail', password: PASSWORD, passwordConfirm: PASSWORD });
    expect(mail.status).toBe(400);
    await admin.put('/api/admin/system', { registrationEnabled: false });
  });

  it('Login / me / Logout', async () => {
    const c = new Client(app);
    const res = await c.login(adminName);
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('admin');
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    const sid = cookies.find((x) => x.startsWith('azb_sid='));
    expect(sid).toBeDefined();
    expect(sid).toMatch(/HttpOnly/i);
    expect(sid).toMatch(/SameSite=Strict/i);
    expect((await c.get('/api/auth/me')).status).toBe(200);
    const out = await c.post('/api/auth/logout');
    expect(out.status).toBe(204);
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });

  it('Session-Token wird nur gehasht gespeichert', async () => {
    const c = new Client(app);
    const res = await c.login(adminName);
    const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((x) => x.startsWith('azb_sid='))!;
    const token = decodeURIComponent(cookie.split(';')[0].slice('azb_sid='.length));
    const rows = await raw(tbl('sessions')).select('id');
    expect(rows.some((r) => r.id === token)).toBe(false);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.id))).toBe(true);
  });

  it('falsches Passwort und unbekannter Benutzer ⇒ 401 mit generischer Meldung', async () => {
    const c = new Client(app);
    const wrong = await c.login(adminName, 'Falsches!Passwort-1');
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.message).toBe('Benutzername oder Passwort falsch.');
    const unknown = await c.login('gibtsnicht', PASSWORD);
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.message).toBe('Benutzername oder Passwort falsch.');
    const logs = await raw(tbl('audit_logs')).where({ action: 'auth.login_failed' });
    expect(logs.length).toBeGreaterThanOrEqual(2);
    for (const l of logs) expect(String(l.details)).not.toContain('Falsches');
  });

  it('deaktivierter Benutzer kann sich nicht anmelden, bestehende Session wird ungültig', async () => {
    const c = new Client(app);
    expect((await c.login('zweiter')).status).toBe(200);
    const users = await admin.get('/api/admin/users');
    const target = users.body.find((u: { username: string }) => u.username === 'zweiter');
    const patch = await admin.patch(`/api/admin/users/${target.id}`, { active: false });
    expect(patch.status).toBe(200);
    expect(patch.body.active).toBe(false);
    expect((await c.get('/api/auth/me')).status).toBe(401);
    const again = await new Client(app).login('zweiter');
    expect(again.status).toBe(401);
    expect(again.body.error.message).toBe('Benutzername oder Passwort falsch.');
    await admin.patch(`/api/admin/users/${target.id}`, { active: true });
    expect((await new Client(app).login('zweiter')).status).toBe(200);
  });

  it('CSRF-Token fehlt ⇒ 403 CSRF_INVALID', async () => {
    const c = new Client(app);
    const res = await c.req('post', '/api/auth/login', { username: adminName, password: PASSWORD }, { csrf: false });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_INVALID');
    // eingeloggter Benutzer ohne CSRF-Header
    const logged = new Client(app);
    await logged.login(adminName);
    const put = await logged.agent.put('/api/settings').set('Origin', ORIGIN).send({ theme: 'dark' });
    expect(put.status).toBe(403);
    expect(put.body.error.code).toBe('CSRF_INVALID');
  });

  it('Passwortänderung beendet andere Sessions', async () => {
    const a = new Client(app);
    const b = new Client(app);
    await a.login('zweiter');
    await b.login('zweiter');
    const newPw = 'Neues!Passwort-2027';
    const ch = await a.put('/api/auth/password', { currentPassword: PASSWORD, newPassword: newPw, newPasswordConfirm: newPw });
    expect(ch.status).toBe(204);
    expect((await a.get('/api/auth/me')).status).toBe(200);
    expect((await b.get('/api/auth/me')).status).toBe(401);
    expect((await new Client(app).login('zweiter', newPw)).status).toBe(200);
    const wrong = await a.put('/api/auth/password', { currentPassword: 'falsch-falsch', newPassword: newPw, newPasswordConfirm: newPw });
    expect(wrong.status).toBe(400);
  });

  it('Profil: Benutzername/E-Mail ändern, Kollision ⇒ 409', async () => {
    const c = new Client(app);
    await c.login(adminName);
    const res = await c.put('/api/profile', { email: 'chefin-neu@example.test' });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('chefin-neu@example.test');
    const clash = await c.put('/api/profile', { username: 'Zweiter' });
    expect(clash.status).toBe(409);
    // E-Mail wird verschlüsselt gespeichert
    const row = await raw(tbl('users')).where({ username_lower: adminName }).first();
    expect(String(row.email_enc)).not.toContain('chefin-neu');
  });

  it('Admin kann sich nicht selbst deaktivieren, letzter Admin bleibt erhalten', async () => {
    const me = admin.user!;
    const self = await admin.patch(`/api/admin/users/${me.id}`, { active: false });
    expect(self.status).toBe(403);
    const del = await admin.delete(`/api/admin/users/${me.id}`);
    expect(del.status).toBe(403);
  });

  it('unbekannte API-Route ⇒ 404 im Fehlerformat, health ok', async () => {
    const c = new Client(app);
    const r = await c.get('/api/gibtsnicht');
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
    expect((await c.get('/api/health')).body).toEqual({ ok: true });
  });
});
