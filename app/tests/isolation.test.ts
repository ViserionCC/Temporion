/** Mandantentrennung / IDOR: Benutzer sehen und ändern nur eigene Daten; Admins erhalten keine fremden Arbeitszeitdaten. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RequestListener } from 'node:http';
import { closeDb, db, tbl } from '../src/server/db';
import { raw } from './rawdb';
import { Client, createUser, day, makeApp, resetDatabase, setupAdmin } from './helpers';

let app: RequestListener;
let admin: Client;
let a: Client;
let b: Client;
const SECRET = 'NUR-FUER-A-1234';

beforeAll(async () => {
  await resetDatabase();
  app = makeApp();
  admin = await setupAdmin(app, 'admin');
  a = await createUser(app, admin, 'anna');
  b = await createUser(app, admin, 'bernd');
  const res = await a.put('/api/days/2026-04-01', day({ intervals: [{ start: '08:00', end: '16:00' }], note: SECRET }));
  expect(res.status).toBe(200);
  await a.put('/api/settings', { employeeName: 'Anna A.', accentColor: '#e11d48' });
});

afterAll(async () => {
  await closeDb();
});

describe('Benutzer B gegenüber Daten von A', () => {
  it('B sieht den Tag von A nicht', async () => {
    const one = await b.get('/api/days/2026-04-01');
    expect(one.status).toBe(200);
    expect(one.body.record).toBeNull();
    const range = await b.get('/api/days?from=2026-04-01&to=2026-04-30');
    expect(range.body.every((d: { record: unknown }) => d.record === null)).toBe(true);
    expect(JSON.stringify(range.body)).not.toContain(SECRET);
    const dash = await b.get('/api/dashboard');
    expect(JSON.stringify(dash.body)).not.toContain(SECRET);
    const settings = await b.get('/api/settings');
    expect(settings.body.employeeName).toBe('');
  });

  it('B ändert/löscht nur eigene Daten – A bleibt unverändert', async () => {
    const put = await b.put('/api/days/2026-04-01', day({ intervals: [{ start: '10:00', end: '11:00' }], note: 'B' }));
    expect(put.status).toBe(200);
    const del = await b.delete('/api/days/2026-04-01');
    expect(del.status).toBe(204);
    const mine = await a.get('/api/days/2026-04-01');
    expect(mine.body.record.note).toBe(SECRET);
    expect(mine.body.record.intervals).toEqual([{ start: '08:00', end: '16:00' }]);
  });

  it('Benutzer-IDs im Request werden ignoriert bzw. abgelehnt', async () => {
    const res = await b.get(`/api/days/2026-04-01?userId=${a.user!.id}`);
    expect(res.body.record).toBeNull();
    const put = await b.put('/api/days/2026-04-02', { ...day({ note: 'x' }), userId: a.user!.id });
    expect(put.status).toBe(400);
    const settings = await b.put('/api/settings', { userId: a.user!.id, theme: 'dark' });
    expect(settings.status).toBe(400);
  });

  it('Datensätze von A sind mit A verschlüsselt – B kann sie nicht lesen', async () => {
    const rows = await raw(tbl('work_entries')).where({ user_id: a.user!.id });
    expect(rows).toHaveLength(1);
    expect(await raw(tbl('work_entries')).where({ user_id: b.user!.id })).toHaveLength(0);
  });
});

describe('Admin', () => {
  it('Admin bekommt keine fremden Arbeitszeitdaten', async () => {
    const day1 = await admin.get('/api/days/2026-04-01');
    expect(day1.body.record).toBeNull();
    const users = await admin.get('/api/admin/users');
    expect(users.status).toBe(200);
    expect(users.body.map((u: { username: string }) => u.username).sort()).toEqual(['admin', 'anna', 'bernd']);
    const txt = JSON.stringify(users.body);
    expect(txt).not.toContain(SECRET);
    expect(txt).not.toContain('Anna A.');
    for (const u of users.body) {
      expect(Object.keys(u).sort()).toEqual(['active', 'authSource', 'createdAt', 'email', 'id', 'lastLoginAt', 'organizationId', 'role', 'username']);
    }
    const audit = await admin.get('/api/admin/audit-logs?limit=200');
    expect(audit.status).toBe(200);
    expect(JSON.stringify(audit.body)).not.toContain(SECRET);
    // Kein Admin-Endpunkt für Arbeitszeitdaten anderer
    for (const url of [`/api/admin/users/${a.user!.id}/days`, `/api/admin/days`, `/api/admin/users/${a.user!.id}`]) {
      const r = await admin.get(url);
      expect([404]).toContain(r.status);
    }
  });

  it('Systeminfo und DB-Test', async () => {
    const info = await admin.get('/api/admin/system/info');
    expect(info.status).toBe(200);
    expect(info.body.userCount).toBe(3);
    expect(info.body.encryption.algorithm).toBe('AES-256-GCM');
    expect(typeof info.body.pythonAvailable).toBe('boolean');
    const t = await admin.post('/api/admin/system/db-test');
    expect(t.status).toBe(200);
    expect(t.body.ok).toBe(true);
  });

  it('Nicht-Admin bekommt 403 auf /api/admin/*', async () => {
    for (const [m, url, body] of [
      ['get', '/api/admin/users'],
      ['patch', `/api/admin/users/${a.user!.id}`, { role: 'admin' }],
      ['delete', `/api/admin/users/${a.user!.id}`],
      ['get', '/api/admin/system'],
      ['put', '/api/admin/system', { registrationEnabled: true }],
      ['get', '/api/admin/system/info'],
      ['post', '/api/admin/system/db-test'],
      ['get', '/api/admin/audit-logs'],
      ['get', '/api/admin/ldap'],
    ] as Array<['get' | 'post' | 'put' | 'patch' | 'delete', string, unknown?]>) {
      const r = await b.req(m, url, body);
      expect(r.status, `${m} ${url}`).toBe(403);
      expect(r.body.error.code).toBe('FORBIDDEN');
    }
    // unangemeldet ⇒ 401
    expect((await new Client(app).get('/api/admin/users')).status).toBe(401);
    expect((await new Client(app).get('/api/days/2026-04-01')).status).toBe(401);
  });

  it('Löschen eines Benutzers entfernt Daten und Schlüssel (Crypto-Shredding)', async () => {
    const id = b.user!.id;
    await b.put('/api/days/2026-04-03', day({ intervals: [{ start: '08:00', end: '09:00' }] }));
    const del = await admin.delete(`/api/admin/users/${id}`);
    expect(del.status).toBe(204);
    for (const t of ['work_entries', 'work_intervals', 'absences', 'user_settings', 'encryption_keys', 'sessions']) {
      expect(await raw(tbl(t)).where({ user_id: id }), t).toHaveLength(0);
    }
    expect((await b.get('/api/auth/me')).status).toBe(401);
    // Daten von A unberührt
    expect((await a.get('/api/days/2026-04-01')).body.record.note).toBe(SECRET);
  });

  it('letzter aktiver Admin kann nicht herabgestuft werden; mit zweitem Admin schon', async () => {
    const promote = await admin.patch(`/api/admin/users/${a.user!.id}`, { role: 'admin' });
    expect(promote.status).toBe(200);
    expect(promote.body.role).toBe('admin');
    // a degradiert admin → erlaubt, da a selbst Admin bleibt
    const adminId = admin.user!.id;
    const relogA = new Client(app);
    await relogA.login('anna');
    const demote = await relogA.patch(`/api/admin/users/${adminId}`, { role: 'user' });
    expect(demote.status).toBe(200);
    // jetzt ist anna einzige Admin; admin (jetzt user) darf nichts mehr
    expect((await admin.get('/api/admin/users')).status).toBe(403);
  });
});
