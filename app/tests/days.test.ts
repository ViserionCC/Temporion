import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RequestListener } from 'node:http';
import { computeBalance, todayInTimeZone, type DayRecord, type DaySummary, type UserSettings } from '@azb/shared';
import { closeDb, db, tbl } from '../src/server/db';
import { raw } from './rawdb';
import { Client, createUser, day, makeApp, resetDatabase, setupAdmin } from './helpers';

let app: RequestListener;
let c: Client;
const NOTE = 'GEHEIME-NOTIZ-4711';

beforeAll(async () => {
  await resetDatabase();
  app = makeApp();
  c = await setupAdmin(app, 'zeitmensch');
});

afterAll(async () => {
  await closeDb();
});

describe('Tage CRUD', () => {
  it('speichert und liest einen Tag (Montag, 9 h Soll)', async () => {
    const put = await c.put('/api/days/2026-03-02', day({
      intervals: [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '18:00' }],
      note: NOTE,
    }));
    expect(put.status).toBe(200);
    const s = put.body as DaySummary;
    expect(s.date).toBe('2026-03-02');
    expect(s.weekday).toBe(1);
    expect(s.status).toBe('recorded');
    expect(s.calc.netMinutes).toBe(540);
    expect(s.calc.breakMinutes).toBe(60);
    expect(s.calc.targetMinutes).toBe(540);
    expect(s.calc.diffMinutes).toBe(0);
    expect(s.record?.note).toBe(NOTE);

    const get = await c.get('/api/days/2026-03-02');
    expect(get.status).toBe(200);
    expect(get.body.record.intervals).toEqual([{ start: '08:00', end: '12:00' }, { start: '13:00', end: '18:00' }]);
  });

  it('aktualisiert einen Tag (Pausenmodus Dauer)', async () => {
    const put = await c.put('/api/days/2026-03-02', day({
      intervals: [{ start: '07:00', end: '17:00' }],
      breakMode: 'duration',
      breakMinutes: 30,
    }));
    expect(put.status).toBe(200);
    expect(put.body.calc.netMinutes).toBe(570);
    expect(put.body.calc.diffMinutes).toBe(30);
    const rows = await raw(tbl('work_entries'));
    expect(rows).toHaveLength(1);
    const ivs = await raw(tbl('work_intervals'));
    expect(ivs).toHaveLength(1);
  });

  it('explizite Pausen (intervals)', async () => {
    const put = await c.put('/api/days/2026-03-03', day({
      intervals: [{ start: '08:00', end: '17:00' }],
      breakMode: 'intervals',
      breaks: [{ start: '12:00', end: '12:45' }],
    }));
    expect(put.status).toBe(200);
    expect(put.body.calc.netMinutes).toBe(495);
    expect(put.body.record.breaks).toEqual([{ start: '12:00', end: '12:45' }]);
  });

  it('Arztbesuch zählt wie Arbeitszeit (halber Tag gearbeitet)', async () => {
    const put = await c.put('/api/days/2026-02-02', day({
      intervals: [{ start: '08:00', end: '12:00' }],
      absence: { type: 'doctor', creditedMinutes: null, note: '' },
    }));
    expect(put.status).toBe(200);
    expect(put.body.calc.creditedMinutes).toBe(300);
    expect(put.body.calc.diffMinutes).toBe(0);
    expect((await c.get('/api/days/2026-02-02')).body.record.absence.type).toBe('doctor');
    expect((await c.delete('/api/days/2026-02-02')).status).toBe(204);
  });

  it('Zeitraum liefert jeden Tag', async () => {
    const res = await c.get('/api/days?from=2026-03-01&to=2026-03-07');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(7);
    const byDate = Object.fromEntries((res.body as DaySummary[]).map((d) => [d.date, d]));
    expect(byDate['2026-03-01'].record).toBeNull();
    expect(byDate['2026-03-02'].record).not.toBeNull();
    expect(byDate['2026-03-03'].record).not.toBeNull();
  });

  it('Abwesenheit ohne Intervalle ⇒ nur absences-Zeile', async () => {
    const before = (await raw(tbl('work_entries'))).length;
    const put = await c.put('/api/days/2026-03-06', day({ absence: { type: 'vacation', creditedMinutes: null, note: '' } }));
    expect(put.status).toBe(200);
    expect(put.body.status).toBe('absence');
    expect(put.body.calc.creditedMinutes).toBe(330); // Freitag-Soll
    expect((await raw(tbl('work_entries'))).length).toBe(before);
    expect((await raw(tbl('absences'))).length).toBe(1);
  });

  it('leerer Tag löscht den Eintrag; DELETE ⇒ 204', async () => {
    await c.put('/api/days/2026-03-09', day({ intervals: [{ start: '08:00', end: '12:00' }] }));
    const empty = await c.put('/api/days/2026-03-09', day());
    expect(empty.status).toBe(200);
    expect(empty.body.record).toBeNull();

    await c.put('/api/days/2026-03-09', day({ intervals: [{ start: '08:00', end: '12:00' }] }));
    const del = await c.delete('/api/days/2026-03-09');
    expect(del.status).toBe(204);
    expect((await c.get('/api/days/2026-03-09')).body.record).toBeNull();
    expect((await c.delete('/api/days/2026-03-09')).status).toBe(204);
  });
});

describe('Validierung', () => {
  it('ungültige Uhrzeit / Datum / Zeitraum ⇒ 400', async () => {
    const t = await c.put('/api/days/2026-03-10', day({ intervals: [{ start: '25:00', end: '26:00' }] }));
    expect(t.status).toBe(400);
    expect(t.body.error.code).toBe('VALIDATION_ERROR');
    expect((await c.put('/api/days/2026-02-30', day({ note: 'x' }))).status).toBe(400);
    expect((await c.get('/api/days/kein-datum')).status).toBe(400);
    expect((await c.get('/api/days?from=2025-01-01&to=2026-12-31')).status).toBe(400);
    expect((await c.get('/api/days?from=2026-03-10&to=2026-03-01')).status).toBe(400);
    expect((await c.get('/api/days')).status).toBe(400);
  });

  it('fachliche Validierung aus shared (Pause außerhalb, gleiche Zeiten, unbekannte Felder)', async () => {
    const br = await c.put('/api/days/2026-03-10', day({
      intervals: [{ start: '08:00', end: '12:00' }], breakMode: 'intervals', breaks: [{ start: '13:00', end: '13:30' }],
    }));
    expect(br.status).toBe(400);
    const same = await c.put('/api/days/2026-03-10', day({ intervals: [{ start: '08:00', end: '08:00' }] }));
    expect(same.status).toBe(400);
    const extra = await c.put('/api/days/2026-03-10', { ...day({ note: 'x' }), userId: 99 });
    expect(extra.status).toBe(400);
  });
});

describe('Nachtschicht & Überschneidung', () => {
  it('Nachtschicht über Mitternacht', async () => {
    const put = await c.put('/api/days/2026-03-04', day({ intervals: [{ start: '22:00', end: '06:00' }] }));
    expect(put.status).toBe(200);
    expect(put.body.calc.crossesMidnight).toBe(true);
    expect(put.body.calc.netMinutes).toBe(480);
  });

  it('Folgetag beginnt vor Ende der Nachtschicht ⇒ 409', async () => {
    const res = await c.put('/api/days/2026-03-05', day({ intervals: [{ start: '05:00', end: '10:00' }] }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    const ok = await c.put('/api/days/2026-03-05', day({ intervals: [{ start: '06:00', end: '10:00' }] }));
    expect(ok.status).toBe(200);
  });

  it('Nachtschicht ragt in bestehenden Folgetag ⇒ 409', async () => {
    await c.put('/api/days/2026-03-12', day({ intervals: [{ start: '05:00', end: '09:00' }] }));
    const res = await c.put('/api/days/2026-03-11', day({ intervals: [{ start: '22:00', end: '06:00' }] }));
    expect(res.status).toBe(409);
  });
});

describe('Dashboard', () => {
  it('liefert Kennzahlen passend zu den gespeicherten Tagen', async () => {
    const today = todayInTimeZone('Europe/Vienna');
    await c.put(`/api/days/${today}`, day({ intervals: [{ start: '08:00', end: '10:00' }] }));
    const res = await c.get('/api/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.today.date).toBe(today);
    expect(res.body.today.calc.netMinutes).toBe(120);
    expect(res.body.weeklyChart).toHaveLength(12);
    expect(Array.isArray(res.body.monthlyChart)).toBe(true);

    const settings = (await c.get('/api/settings')).body as UserSettings;
    const from = today < '2026-03-01' ? today : '2026-03-01';
    const to = today > '2026-03-31' ? today : '2026-03-31';
    const days = (await c.get(`/api/days?from=${from}&to=${to}`)).body as DaySummary[];
    const records = days.map((d) => d.record).filter((r): r is DayRecord => r !== null);
    expect(res.body.balanceMinutes).toBe(computeBalance(records, settings, today));
  });
});

describe('Einstellungen', () => {
  it('liefert Standardwerte und speichert gültige Änderungen', async () => {
    const g = await c.get('/api/settings');
    expect(g.status).toBe(200);
    expect(g.body.timezone).toBe('Europe/Vienna');
    const p = await c.put('/api/settings', { accentColor: '#16a34a', theme: 'dark', weeklyTargetMinutes: { 5: 300 }, employeeName: 'Max Muster' });
    expect(p.status).toBe(200);
    expect(p.body.accentColor).toBe('#16a34a');
    expect(p.body.weeklyTargetMinutes['5']).toBe(300);
    expect(p.body.weeklyTargetMinutes['1']).toBe(540);
    const again = await c.get('/api/settings');
    expect(again.body.theme).toBe('dark');
  });

  it('ungültige Einstellungen ⇒ 400', async () => {
    expect((await c.put('/api/settings', { accentColor: 'red' })).status).toBe(400);
    expect((await c.put('/api/settings', { theme: 'pink' })).status).toBe(400);
    expect((await c.put('/api/settings', { timezone: 'Mars/Olympus' })).status).toBe(400);
    expect((await c.put('/api/settings', { timezone: '+01:00' })).status).toBe(400);
    expect((await c.put('/api/settings', { weeklyTargetMinutes: { 1: 2000 } })).status).toBe(400);
    expect((await c.put('/api/settings', { weeklyTargetMinutes: { 8: 10 } })).status).toBe(400);
    expect((await c.put('/api/settings', { unbekannt: true })).status).toBe(400);
  });
});

describe('Verschlüsselung in der DB', () => {
  it('Rohdaten enthalten kein Datum, keine Uhrzeit, keine Notiz im Klartext', async () => {
    await c.put('/api/days/2026-03-13', day({ intervals: [{ start: '08:15', end: '16:45' }], note: NOTE, absence: { type: 'other', creditedMinutes: 30, note: NOTE } }));
    const dump = JSON.stringify({
      e: await raw(tbl('work_entries')),
      i: await raw(tbl('work_intervals')),
      a: await raw(tbl('absences')),
      s: await raw(tbl('user_settings')),
    });
    expect(dump).not.toContain('2026-03');
    expect(dump).not.toContain('08:15');
    expect(dump).not.toContain('16:45');
    expect(dump).not.toContain(NOTE);
    expect(dump).not.toContain('Max Muster');
    expect(dump).not.toContain('#16a34a');
    const entry = await raw(tbl('work_entries')).first();
    expect(String(entry.payload_enc)).toMatch(/^v1\./);
    expect(String(entry.day_key)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('Gleichzeitige Benutzer', () => {
  it('viele Benutzer speichern gleichzeitig neue Tage ohne Deadlock-Fehler und ohne Vermischung', async () => {
    const users: Client[] = [];
    for (let i = 0; i < 8; i++) users.push(await createUser(app, c, `parallel${i}`));
    const dates = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'];
    for (let round = 0; round < 3; round++) {
      const res = await Promise.all(
        users.flatMap((u, i) => dates.map((d) => u.put(`/api/days/${d}`, day({ note: `Benutzer ${i} Runde ${round}` })))),
      );
      expect(res.map((r) => r.status).filter((s) => s !== 200)).toEqual([]);
      for (const [i, u] of users.entries()) {
        for (const d of dates) expect(JSON.stringify((await u.get(`/api/days/${d}`)).body)).toContain(`Benutzer ${i} Runde ${round}`);
      }
      const del = await Promise.all(users.flatMap((u) => dates.map((d) => u.delete(`/api/days/${d}`))));
      expect(del.filter((r) => r.status >= 400).map((r) => r.status)).toEqual([]);
    }
  });
});
