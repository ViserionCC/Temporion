/** Optionale Funktionen: Organisations-Standard, Benutzer-Override, Prüfung beim Speichern. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RequestListener } from 'node:http';
import { closeDb, db } from '../src/server/db';
import { raw } from './rawdb';
import { Client, createUser, day, makeApp, resetDatabase, setupAdmin } from './helpers';

let app: RequestListener;
let admin: Client;
let a: Client;
const COMP = day({ absence: { type: 'comp_time', creditedMinutes: null, note: '' } });

beforeAll(async () => {
  await resetDatabase();
  app = makeApp();
  admin = await setupAdmin(app, 'admin');
  a = await createUser(app, admin, 'anna');
});
afterAll(async () => { await closeDb(); });

describe('Einrichtungsassistent', () => {
  it('ist für neue Benutzer offen, wird pro Benutzer gespeichert und akzeptiert nur Booleans', async () => {
    expect((await a.get('/api/settings')).body.onboardingDone ?? false).toBe(false);
    expect((await a.put('/api/settings', { onboardingDone: 'ja' })).status).toBe(400);
    expect((await a.put('/api/settings', { onboardingDone: true, employeeName: 'Anna A' })).body.onboardingDone).toBe(true);
    expect((await a.get('/api/settings')).body.onboardingDone).toBe(true);
    expect((await admin.get('/api/settings')).body.onboardingDone ?? false).toBe(false);
  });
});

describe('Funktionen', () => {
  it('standardmäßig an', async () => {
    expect((await a.get('/api/features')).body).toEqual({ org: { compTime: true, overtime: true }, effective: { compTime: true, overtime: true } });
    expect((await a.put('/api/days/2026-05-04', COMP)).status).toBe(200);
  });

  it('nur Admins schalten die Organisation um', async () => {
    expect((await a.put('/api/admin/features', { compTime: false, overtime: false })).status).toBe(403);
    const r = await admin.put('/api/admin/features', { compTime: false, overtime: false });
    expect(r.body).toEqual({ compTime: false, overtime: false });
    expect((await admin.put('/api/admin/features', { compTime: 'x', overtime: false })).status).toBe(400);
  });

  it('abgeschaltet: neuer Zeitausgleich wird abgelehnt, vorhandener bleibt bearbeitbar', async () => {
    expect((await a.get('/api/features')).body.effective).toEqual({ compTime: false, overtime: false });
    expect((await a.put('/api/days/2026-05-05', COMP)).status).toBe(400);
    expect((await a.put('/api/days/2026-05-04', day({ absence: { type: 'comp_time', creditedMinutes: null, note: 'neu' } }))).status).toBe(200);
  });

  it('Benutzer kann unter Erweitert selbst einschalten – nur für sich', async () => {
    const b = await createUser(app, admin, 'bernd');
    expect((await a.put('/api/settings', { featureCompTime: true, featureOvertime: true })).status).toBe(200);
    expect((await a.get('/api/features')).body.effective).toEqual({ compTime: true, overtime: true });
    expect((await a.put('/api/days/2026-05-05', COMP)).status).toBe(200);
    expect((await b.get('/api/features')).body.effective).toEqual({ compTime: false, overtime: false });
    expect((await b.put('/api/days/2026-05-06', COMP)).status).toBe(400);
    expect((await a.put('/api/settings', { featureCompTime: 'ja' })).status).toBe(400);
    expect((await a.put('/api/settings', { featureCompTime: null })).status).toBe(200);
    expect((await a.get('/api/features')).body.effective.compTime).toBe(false);
  });
});
