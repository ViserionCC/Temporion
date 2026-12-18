/**
 * End-to-End-Smoke-Test (QA): kompletter Ablauf gegen createApp() mit echter MariaDB
 * (Tabellenpräfix test_, erzwungen in setup-env.ts) und echtem Python-Excel-Export.
 *
 * Vorbedingung: .env im Projektroot mit DB-Zugang, Python + openpyxl.
 * Es werden ausschließlich Tabellen mit Präfix "test_" gedroppt/angelegt.
 * Die Excel-Originaldateien werden nur gelesen.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DashboardData, DayInput, DaySummary, ImportPreview, PublicUser, UserSettings } from '@azb/shared';
import { todayInTimeZone } from '@azb/shared';

const ORIGIN = process.env.APP_ORIGIN ?? 'http://localhost:5173';
const ROOT = resolve(import.meta.dirname, '../..');
const PYTHON = process.env.PYTHON_BIN || 'python';
const NOTE_MARKER = 'QA-GEHEIM-NOTIZ-7f3a';
const pw = () => `Qa!${randomBytes(9).toString('base64url')}9z`;

type Agent = ReturnType<typeof request.agent>;

let app: Express;
let db: typeof import('../src/db/knex').db;
let tbl: typeof import('../src/db/knex').tbl;
let tmp: string;

const admin = { username: 'qa_admin', email: 'qa.admin@example.test', password: pw() };
const userB = { username: 'qa_user', email: 'qa.user@example.test', password: pw() };
let agentA: Agent;
let agentB: Agent;
let csrfA = '';
let csrfB = '';
let adminId = 0;
let userBId = 0;

async function getCsrf(agent: Agent): Promise<string> {
  const r = await agent.get('/api/auth/csrf').set('Origin', ORIGIN);
  expect(r.status).toBe(200);
  expect(typeof r.body.csrfToken).toBe('string');
  return r.body.csrfToken as string;
}

/** Unsichere Methode mit CSRF-Header + Origin */
function send(agent: Agent, method: 'post' | 'put' | 'patch' | 'delete', url: string, csrf: string) {
  return agent[method](url).set('Origin', ORIGIN).set('X-CSRF-Token', csrf);
}

function binaryParser(res: NodeJS.ReadableStream & { setEncoding: (e: string) => void }, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}

type Cells = Record<string, Record<string, { v: string; c: string | null }>>;
/** Liest alle Zellen einer xlsx per openpyxl: v = Wert/Formel, c = zwischengespeicherter Wert (data_only). */
function readXlsx(buf: Buffer, name: string): { sheets: string[]; cells: Cells } {
  const file = join(tmp, name);
  writeFileSync(file, buf);
  const script = `
import json, sys, datetime, openpyxl
f = sys.argv[1]
wb = openpyxl.load_workbook(f)
wbc = openpyxl.load_workbook(f, data_only=True)
def s(v):
    if v is None: return None
    return str(v)
out = {"sheets": wb.sheetnames, "cells": {}}
for ws in wb.worksheets:
    wc = wbc[ws.title]
    d = {}
    for row in ws.iter_rows(min_row=1, max_row=min(ws.max_row, 60), max_col=min(ws.max_column, 20)):
        for c in row:
            if c.value is None: continue
            d[c.coordinate] = {"v": s(c.value), "c": s(wc[c.coordinate].value)}
    out["cells"][ws.title] = d
print(json.dumps(out))
`;
  const stdout = execFileSync(PYTHON, ['-I', '-c', script, file], { encoding: 'utf8' });
  return JSON.parse(stdout);
}

const day = (p: Partial<DayInput>): DayInput => ({
  intervals: [], breakMode: 'none', breaks: [], breakMinutes: 0, note: '', absence: null, ...p,
});

/** Testwoche KW 46/2026 (Mo 09.11. – So 15.11.), keine Feiertage */
const WEEK: Record<string, DayInput> = {
  '2026-11-09': day({ intervals: [{ start: '08:00', end: '12:00' }, { start: '12:30', end: '17:00' }], note: NOTE_MARKER }), // 510 → +30
  '2026-11-10': day({ intervals: [{ start: '08:00', end: '17:00' }], breakMode: 'duration', breakMinutes: 30 }), // 510 → +30
  '2026-11-11': day({ absence: { type: 'vacation', creditedMinutes: null, note: '' } }), // 480 → 0
  '2026-11-12': day({ intervals: [{ start: '22:00', end: '06:00' }], breakMode: 'intervals', breaks: [{ start: '02:00', end: '02:30' }] }), // 450 → −30
  '2026-11-13': day({ intervals: [{ start: '08:00', end: '11:00' }] }), // 180 vs 240 → −60
};
const SETTINGS: Partial<UserSettings> = {
  accentColor: '#16a34a',
  weeklyTargetMinutes: { 1: 480, 2: 480, 3: 480, 4: 480, 5: 240, 6: 0, 7: 0 },
  balanceStartMinutes: 120,
  employeeName: 'QA Testerin',
};

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'azb-e2e-'));
  const knexMod = await import('../src/db/knex');
  db = knexMod.db;
  tbl = knexMod.tbl;
  expect(tbl('users')).toBe('test_users'); // Sicherheitsnetz: niemals Produktivtabellen
  // Nur test_-Tabellen droppen (gleiche Verbindung für FOREIGN_KEY_CHECKS)
  const [rows] = (await db.raw(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'test\\_%'",
  )) as [Array<{ name: string }>];
  const names = rows.map((r) => r.name).filter((n) => n.startsWith('test_'));
  await db.transaction(async (trx) => {
    await trx.raw('SET FOREIGN_KEY_CHECKS = 0');
    try {
      for (const n of names) await trx.raw('DROP TABLE IF EXISTS ??', [n]);
    } finally {
      await trx.raw('SET FOREIGN_KEY_CHECKS = 1');
    }
  });
  const { runMigrations } = await import('../src/db/migrate');
  await runMigrations();
  const { initCrypto } = await import('../src/crypto/index');
  initCrypto();
  const rl = (await import('../src/security/rateLimit')) as { resetRateLimits?: () => Promise<void> | void };
  await rl.resetRateLimits?.();
  const { createApp } = await import('../src/app');
  app = (await createApp()) as Express;
  agentA = request.agent(app);
  agentB = request.agent(app);
});

afterAll(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await db?.destroy();
});

describe('E2E-Smoke', () => {
  it('0. Health, Status vor Ersteinrichtung, ohne Session 401', async () => {
    expect((await request(app).get('/api/health')).body).toEqual({ ok: true });
    const st = await request(app).get('/api/auth/status');
    expect(st.status).toBe(200);
    expect(st.body.setupRequired).toBe(true);
    for (const url of ['/api/auth/me', '/api/days?from=2026-11-01&to=2026-11-30', '/api/dashboard', '/api/settings', '/api/export?mode=all', '/api/admin/users']) {
      const r = await request(app).get(url);
      expect(r.status, url).toBe(401);
      expect(r.body?.error?.code, url).toBe('UNAUTHORIZED');
    }
  });

  it('1. erster Benutzer wird Admin', async () => {
    csrfA = await getCsrf(agentA);
    const r = await send(agentA, 'post', '/api/auth/register', csrfA).send({ ...admin, passwordConfirm: admin.password });
    expect(r.status).toBe(201);
    const u = r.body.user as PublicUser;
    expect(u.role).toBe('admin');
    expect(u.username).toBe(admin.username);
    expect(u.email).toBe(admin.email);
    expect(u.authSource).toBe('local');
    adminId = u.id;
    const me = await agentA.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.role).toBe('admin');
  });

  it('2. CSRF: Registrierung ohne Header → 403 CSRF_INVALID', async () => {
    const r = await agentB.post('/api/auth/register').set('Origin', ORIGIN).send({ ...userB, passwordConfirm: userB.password });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('CSRF_INVALID');
  });

  it('3. Registrierung nach Ersteinrichtung deaktiviert', async () => {
    const st = await request(app).get('/api/auth/status');
    expect(st.body.setupRequired).toBe(false);
    expect(st.body.registrationEnabled).toBe(false);
    csrfB = await getCsrf(agentB);
    const r = await send(agentB, 'post', '/api/auth/register', csrfB).send({ ...userB, passwordConfirm: userB.password });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('REGISTRATION_DISABLED');
  });

  it('4. Admin aktiviert Registrierung, zweiter Benutzer wird User', async () => {
    const s = await send(agentA, 'put', '/api/admin/system', csrfA).send({ registrationEnabled: true });
    expect(s.status).toBe(200);
    expect(s.body.registrationEnabled).toBe(true);
    const r = await send(agentB, 'post', '/api/auth/register', csrfB).send({ ...userB, passwordConfirm: userB.password });
    expect(r.status).toBe(201);
    expect(r.body.user.role).toBe('user');
    userBId = r.body.user.id;
    expect(userBId).not.toBe(adminId);
    // doppelter Benutzername → 409
    const c = request.agent(app);
    const t = await getCsrf(c);
    const dup = await send(c, 'post', '/api/auth/register', t).send({ ...userB, email: 'other@example.test', passwordConfirm: userB.password });
    expect(dup.status).toBe(409);
    // Registrierung wieder schließen
    expect((await send(agentA, 'put', '/api/admin/system', csrfA).send({ registrationEnabled: false })).status).toBe(200);
  });

  it('5. Einstellungen ändern (Akzentfarbe, Soll)', async () => {
    const r = await send(agentB, 'put', '/api/settings', csrfB).send(SETTINGS);
    expect(r.status).toBe(200);
    expect(r.body.accentColor).toBe('#16a34a');
    expect(r.body.weeklyTargetMinutes['5']).toBe(240);
    const g = await agentB.get('/api/settings');
    expect(g.body.accentColor).toBe('#16a34a');
    expect(g.body.balanceStartMinutes).toBe(120);
    // ungültige Farbe → 400
    const bad = await send(agentB, 'put', '/api/settings', csrfB).send({ accentColor: 'red;}' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    // Einstellungen von A unverändert
    expect((await agentA.get('/api/settings')).body.accentColor).not.toBe('#16a34a');
  });

  it('6. Woche mit Arbeitszeiten, Urlaub und Nachtschicht erfassen', async () => {
    for (const [date, input] of Object.entries(WEEK)) {
      const r = await send(agentB, 'put', `/api/days/${date}`, csrfB).send(input);
      expect(r.status, `${date}: ${JSON.stringify(r.body)}`).toBe(200);
      expect((r.body as DaySummary).date).toBe(date);
    }
    const thu = await agentB.get('/api/days/2026-11-12');
    expect(thu.body.calc.netMinutes).toBe(450);
    expect(thu.body.calc.crossesMidnight).toBe(true);
  });

  it('6a. Validierung und Überschneidung mit Folge-/Vortag', async () => {
    const invalid = await send(agentB, 'put', '/api/days/2026-11-16', csrfB).send(day({ intervals: [{ start: '25:00', end: '12:00' }] }));
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
    // Fr beginnt 05:00, Nachtschicht vom Do endet 06:00 → 409
    const overlapNext = await send(agentB, 'put', '/api/days/2026-11-13', csrfB).send(day({ intervals: [{ start: '05:00', end: '11:00' }] }));
    expect(overlapNext.status).toBe(409);
    // Do-Nachtschicht bis 09:00 würde in Fr 08:00 hineinragen → 409
    const overlapPrev = await send(agentB, 'put', '/api/days/2026-11-12', csrfB).send(day({ intervals: [{ start: '22:00', end: '09:00' }] }));
    expect(overlapPrev.status).toBe(409);
    // Ungültiges Datum
    expect((await agentB.get('/api/days/2026-02-30')).status).toBe(400);
    expect((await send(agentB, 'put', '/api/days/2026-13-01', csrfB).send(WEEK['2026-11-13'])).status).toBe(400);
  });

  it('7. Wochen- und Monatsliste', async () => {
    const w = await agentB.get('/api/days?from=2026-11-09&to=2026-11-15');
    expect(w.status).toBe(200);
    const days = w.body as DaySummary[];
    expect(days.map((d) => d.date)).toEqual(['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15']);
    expect(days.map((d) => d.calc.actualMinutes)).toEqual([510, 510, 480, 450, 180, 0, 0]);
    expect(days.map((d) => d.calc.diffMinutes)).toEqual([30, 30, 0, -30, -60, 0, 0]);
    expect(days.map((d) => d.calc.targetMinutes)).toEqual([480, 480, 480, 480, 240, 0, 0]);
    expect(days.map((d) => d.status)).toEqual(['recorded', 'recorded', 'absence', 'recorded', 'recorded', 'free', 'free']);
    expect(days[0].record?.note).toBe(NOTE_MARKER);
    expect(days[1].calc.breakMinutes).toBe(30);
    expect(days[2].calc.creditedMinutes).toBe(480);

    const m = await agentB.get('/api/days?from=2026-11-01&to=2026-11-30');
    expect(m.status).toBe(200);
    const month = m.body as DaySummary[];
    expect(month).toHaveLength(30);
    expect(month.reduce((a, d) => a + d.calc.actualMinutes, 0)).toBe(2130);
    expect(month.reduce((a, d) => a + d.calc.targetMinutes, 0)).toBe(9120);
    expect(month.filter((d) => d.record).length).toBe(5);
    if (todayInTimeZone() > '2026-11-30') expect(month.filter((d) => d.status === 'missing').length).toBe(16);

    // Zeitraum > 400 Tage bzw. from > to → 400
    expect((await agentB.get('/api/days?from=2025-01-01&to=2026-12-31')).status).toBe(400);
    expect((await agentB.get('/api/days?from=2026-12-01&to=2026-11-01')).status).toBe(400);
  });

  it('8. Dashboard-Werte exakt', async () => {
    const r = await agentB.get('/api/dashboard');
    expect(r.status).toBe(200);
    const d = r.body as DashboardData;
    const today = todayInTimeZone();
    expect(d.today.date).toBe(today);
    expect(d.balanceMinutes).toBe(120 - 30);
    expect(d.recent.map((x) => x.date)).toEqual(['2026-11-13', '2026-11-12', '2026-11-11', '2026-11-10', '2026-11-09']);
    expect(d.weeklyChart).toHaveLength(12);
    expect(d.monthlyChart).toHaveLength(12);
    expect(d.balanceChart).toHaveLength(26);
    expect(d.balanceChart[d.balanceChart.length - 1].balanceMinutes).toBe(90);
    if (today.startsWith('2026-')) {
      expect(d.year.actualMinutes).toBe(2130 + 2 * 480); // + automatische Urlaubstage 24.12. und 31.12. (je 8:00)
      expect(d.year.diffMinutes).toBe(-30);
      expect(d.year.recordedDays).toBe(5);
      expect(d.year.absenceDays.vacation).toBe(1 + 2); // + 24.12. und 31.12. automatisch
      const nov = d.monthlyChart.find((p) => p.key === '2026-11')!;
      expect(nov.actualMinutes).toBe(2130);
      expect(nov.targetMinutes).toBe(9120);
      const kw46 = d.weeklyChart.find((p) => p.key === '2026-W46');
      if (kw46) {
        expect(kw46.actualMinutes).toBe(2130);
        expect(kw46.targetMinutes).toBe(2160);
      }
    }
    // A sieht nichts von B
    const a = await agentA.get('/api/dashboard');
    expect(a.body.recent).toEqual([]);
    expect(a.body.balanceMinutes).toBe(0);
  });

  describe('9. Excel-Export', () => {
    const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const cases: Array<[string, string]> = [
      ['month', '/api/export?mode=month&year=2026&month=11'],
      ['year', '/api/export?mode=year&year=2026'],
      ['range', '/api/export?mode=range&from=2026-11-09&to=2026-11-15'],
      ['all', '/api/export?mode=all'],
    ];
    for (const [mode, url] of cases) {
      it(`Export ${mode}: Content-Type, Dateiname, PK-Signatur, Zellwerte`, async () => {
        const r = await agentB.get(url).buffer(true).parse(binaryParser as never);
        expect(r.status, String(r.body)).toBe(200);
        expect(r.headers['content-type']).toContain(XLSX);
        const cd = String(r.headers['content-disposition']);
        expect(cd).toMatch(/attachment/);
        expect(cd).toMatch(/Arbeitszeitaufzeichnung_[^"]*\.xlsx/);
        const buf = r.body as Buffer;
        expect(buf.subarray(0, 2).toString('latin1')).toBe('PK');
        const x = readXlsx(buf, `${mode}.xlsx`);
        expect(x.sheets.length).toBeGreaterThan(0);
        const sheet = 'November 2026';
        expect(x.sheets).toContain(sheet);
        if (mode === 'year') expect(x.sheets).toHaveLength(12);
        if (mode === 'month' || mode === 'range' || mode === 'all') expect(x.sheets).toEqual([sheet]);
        assertNovemberSheet(x.cells[sheet]);
      });
    }

    it('Export: ungültige Parameter → 400', async () => {
      expect((await agentB.get('/api/export?mode=month&year=2026&month=13')).status).toBe(400);
      expect((await agentB.get('/api/export?mode=foo')).status).toBe(400);
    });
  });

  it('10. Import-Vorschau mit Arbeitszeiten_2026.xlsx (nur lesen)', async () => {
    const r = await send(agentB, 'post', '/api/import/preview', csrfB).attach('file', join(ROOT, 'Arbeitszeiten_2026.xlsx'));
    expect(r.status, JSON.stringify(r.body).slice(0, 500)).toBe(200);
    const p = r.body as ImportPreview;
    expect(Array.isArray(p.days)).toBe(true);
    expect(Array.isArray(p.warnings)).toBe(true);
    expect(p.days.length).toBeGreaterThan(20);
    for (const d of p.days) {
      expect(d.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(typeof d.exists).toBe('boolean');
      expect(Array.isArray(d.input.intervals)).toBe(true);
    }
    expect(p.days.some((d) => d.date.startsWith('2026-03'))).toBe(true);
    // Kein .xlsx → 400
    const bad = await send(agentB, 'post', '/api/import/preview', csrfB).attach('file', Buffer.from('kein excel'), 'x.txt');
    expect(bad.status).toBe(400);
  });

  it('11. Admin-Endpunkte als User → 403', async () => {
    const calls: Array<[('get' | 'put' | 'patch' | 'delete' | 'post'), string, unknown?]> = [
      ['get', '/api/admin/users'],
      ['patch', `/api/admin/users/${userBId}`, { role: 'admin' }],
      ['patch', `/api/admin/users/${adminId}`, { active: false }],
      ['delete', `/api/admin/users/${adminId}`],
      ['get', '/api/admin/system'],
      ['put', '/api/admin/system', { registrationEnabled: true }],
      ['get', '/api/admin/system/info'],
      ['post', '/api/admin/system/db-test'],
      ['get', '/api/admin/audit-logs'],
      ['get', '/api/admin/ldap'],
      ['put', '/api/admin/ldap/ldap', { enabled: false }],
      ['post', '/api/admin/ldap/ad/test', {}],
    ];
    for (const [m, url, body] of calls) {
      const r = m === 'get' ? await agentB.get(url) : await send(agentB, m, url, csrfB).send(body ?? {});
      expect(r.status, `${m.toUpperCase()} ${url}`).toBe(403);
      expect(r.body.error.code, url).toBe('FORBIDDEN');
    }
    // Rolle von B unverändert
    expect((await agentB.get('/api/auth/me')).body.user.role).toBe('user');
  });

  it('12. Admin-Antworten enthalten keine Arbeitszeitdaten', async () => {
    const urls = ['/api/admin/users', '/api/admin/system', '/api/admin/system/info', '/api/admin/audit-logs?limit=200&offset=0', '/api/admin/ldap'];
    const forbidden = [NOTE_MARKER, '22:00', '06:00', '12:30', 'intervals', 'payload', 'breakMinutes', 'creditedMinutes', '2026-11-09', '2026-11-12', 'vacation'];
    for (const url of urls) {
      const r = await agentA.get(url);
      expect(r.status, url).toBe(200);
      const text = JSON.stringify(r.body);
      for (const f of forbidden) expect(text.includes(f), `${url} enthält "${f}"`).toBe(false);
    }
    const users = (await agentA.get('/api/admin/users')).body as Array<Record<string, unknown>>;
    expect(users.map((u) => u.username).sort()).toEqual([admin.username, userB.username].sort());
    for (const u of users) {
      expect(u).not.toHaveProperty('passwordHash');
      expect(u).not.toHaveProperty('password_hash');
    }
    // keine versteckten Admin-Pfade für fremde Arbeitszeiten
    for (const url of [`/api/admin/users/${userBId}/days`, `/api/admin/days?userId=${userBId}`, `/api/admin/users/${userBId}/export`, `/api/admin/dashboard?userId=${userBId}`]) {
      const r = await agentA.get(url);
      expect([404, 405], url).toContain(r.status);
      expect(JSON.stringify(r.body)).not.toContain(NOTE_MARKER);
    }
  });

  // Regressionstest zu Befund F-2 (QA-BERICHT, behoben): Exportzeitraum darf nicht im Audit-Log landen.
  it('12a. Audit-Log enthält keine Datumsangaben aus Exporten (F-2)', async () => {
    const r = await agentA.get('/api/admin/audit-logs?limit=200&offset=0');
    expect(JSON.stringify(r.body)).not.toMatch(/2026-11-(09|15)/);
  });

  it('13. IDOR-Versuche und Header-Manipulation', async () => {
    // A liest Datum, an dem B Daten hat → eigener (leerer) Tag
    const a1 = await agentA.get('/api/days/2026-11-09');
    expect(a1.status).toBe(200);
    expect(a1.body.record).toBeNull();
    // Parameter-/Header-Manipulation
    for (const url of [`/api/days/2026-11-09?userId=${userBId}`, `/api/days?from=2026-11-09&to=2026-11-15&userId=${userBId}&user_id=${userBId}`, `/api/dashboard?userId=${userBId}`]) {
      const r = await agentA.get(url).set('X-User-Id', String(userBId)).set('X-Forwarded-User', userB.username);
      expect(JSON.stringify(r.body), url).not.toContain(NOTE_MARKER);
    }
    const exp = await agentA.get(`/api/export?mode=all&userId=${userBId}`).set('X-User-Id', String(userBId)).buffer(true).parse(binaryParser as never);
    if (exp.status === 200) {
      const x = readXlsx(exp.body as Buffer, 'idor.xlsx');
      expect(JSON.stringify(x.cells)).not.toContain(NOTE_MARKER);
    }
    // Schreiben mit fremder userId im Body → landet bei A, nicht bei B
    const w = await send(agentA, 'put', '/api/days/2026-11-09', csrfA)
      .set('X-User-Id', String(userBId))
      .send({ ...day({ intervals: [{ start: '09:00', end: '10:00' }], note: 'A' }), userId: userBId, user_id: userBId });
    expect([200, 400]).toContain(w.status);
    const b1 = await agentB.get('/api/days/2026-11-09');
    expect(b1.body.record.note).toBe(NOTE_MARKER);
    expect(b1.body.calc.netMinutes).toBe(510);
    // A löscht "seinen" Tag → B unberührt
    const del = await send(agentA, 'delete', '/api/days/2026-11-09', csrfA).set('X-User-Id', String(userBId));
    expect([204, 404]).toContain(del.status);
    expect((await agentB.get('/api/days/2026-11-09')).body.record.note).toBe(NOTE_MARKER);
    // Rollen-Eskalation über Profil/Settings wird ignoriert oder abgelehnt
    const prof = await send(agentB, 'put', '/api/profile', csrfB).send({ role: 'admin', id: adminId });
    expect([200, 400]).toContain(prof.status);
    const st = await send(agentB, 'put', '/api/settings', csrfB).send({ role: 'admin', userId: adminId });
    expect([200, 400]).toContain(st.status);
    expect((await agentB.get('/api/auth/me')).body.user.role).toBe('user');
    // Gefälschtes Session-Cookie
    const forged = await request(app).get('/api/days/2026-11-09').set('Cookie', `azb_sid=${randomBytes(32).toString('base64url')}`);
    expect(forged.status).toBe(401);
    // Pfad-Manipulation
    for (const p of ['/api/days/..%2F..%2Fadmin%2Fusers', '/api/days/2026-11-09%27%20OR%201%3D1', '/api/days/2026-11-9']) {
      const r = await agentA.get(p);
      expect([400, 404], p).toContain(r.status);
    }
  });

  it('14. CSRF: ohne/falscher Header, falscher Origin → 403', async () => {
    const body = day({ intervals: [{ start: '08:00', end: '09:00' }] });
    const noHeader = await agentB.put('/api/days/2026-11-16').set('Origin', ORIGIN).send(body);
    expect(noHeader.status).toBe(403);
    expect(noHeader.body.error.code).toBe('CSRF_INVALID');
    const wrong = await agentB.put('/api/days/2026-11-16').set('Origin', ORIGIN).set('X-CSRF-Token', 'falsch').send(body);
    expect(wrong.status).toBe(403);
    const evil = await agentB.put('/api/days/2026-11-16').set('Origin', 'https://evil.example').set('X-CSRF-Token', csrfB).send(body);
    expect(evil.status).toBe(403);
    const otherToken = await agentB.put('/api/days/2026-11-16').set('Origin', ORIGIN).set('X-CSRF-Token', csrfA).send(body);
    expect(otherToken.status).toBe(403);
    expect((await agentB.get('/api/days/2026-11-16')).body.record).toBeNull();
  });

  it('15. Datenbank enthält keine Klartext-Arbeitszeitdaten', async () => {
    const dump: string[] = [];
    for (const t of ['work_entries', 'work_intervals', 'absences', 'user_settings', 'users', 'audit_logs']) {
      const rows = await db(tbl(t)).select('*');
      dump.push(JSON.stringify(rows));
      if (['work_entries', 'work_intervals', 'absences', 'user_settings'].includes(t)) {
        for (const r of rows) expect(String((r as { payload_enc: string }).payload_enc)).toMatch(/^v1\.\d+\./);
      }
    }
    const all = dump.join('\n');
    for (const f of [NOTE_MARKER, '"22:00"', '2026-11-09', userB.email, admin.email, '#16a34a', userB.password]) {
      expect(all.includes(f), `Klartext "${f}" in DB`).toBe(false);
    }
    expect(await db(tbl('work_entries')).where({ user_id: userBId }).count({ n: '*' })).toEqual([{ n: 4 }]);
  });

  it('15a. Import-Commit der Vorschau (Admin, eigene Daten) – B bleibt unberührt', async () => {
    const pv = await send(agentA, 'post', '/api/import/preview', csrfA).attach('file', join(ROOT, 'Arbeitszeiten_2026.xlsx'));
    expect(pv.status).toBe(200);
    const preview = pv.body as ImportPreview;
    const days = preview.days.map(({ date, input }) => ({ date, input }));
    const r = await send(agentA, 'post', '/api/import/commit', csrfA).send({ days, overwrite: false });
    expect(r.status, JSON.stringify(r.body).slice(0, 500)).toBe(200);
    expect(r.body.errors).toEqual([]);
    expect(r.body.imported + r.body.skipped).toBe(days.length);
    // erneuter Import ohne Überschreiben → alles übersprungen
    const again = await send(agentA, 'post', '/api/import/commit', csrfA).send({ days, overwrite: false });
    expect(again.body.imported).toBe(0);
    expect(again.body.skipped).toBe(days.length);
    // B unverändert
    const b = await agentB.get('/api/days?from=2026-11-09&to=2026-11-15');
    expect((b.body as DaySummary[]).map((d) => d.calc.actualMinutes)).toEqual([510, 510, 480, 450, 180, 0, 0]);
  });

  it('16. Logout invalidiert Session', async () => {
    const r = await send(agentB, 'post', '/api/auth/logout', csrfB);
    expect(r.status).toBe(204);
    expect((await agentB.get('/api/auth/me')).status).toBe(401);
    expect((await agentB.get('/api/days/2026-11-09')).status).toBe(401);
    // Login wieder möglich, falsches Passwort → 401
    const t = await getCsrf(agentB);
    const bad = await send(agentB, 'post', '/api/auth/login', t).send({ username: userB.username, password: 'falsch-falsch' });
    expect(bad.status).toBe(401);
    const ok = await send(agentB, 'post', '/api/auth/login', t).send({ username: userB.username, password: userB.password });
    expect(ok.status).toBe(200);
    expect(ok.body.user.role).toBe('user');
  });
});

/** Prüft das Novemberblatt gemäß Zellzuordnung (docs/EXCEL.md / excel/azb_excel/export.py): Zeile = Tag + 2 */
function assertNovemberSheet(c: Record<string, { v: string; c: string | null }>): void {
  expect(c).toBeDefined();
  const v = (ref: string) => c[ref]?.v ?? null;
  const minutes = (ref: string) => {
    const raw = c[ref]?.c ?? c[ref]?.v;
    if (raw == null) return null;
    // openpyxl liefert Zellen mit Format [h]:mm als timedelta ("8:30:00", "1 day, 0:30:00")
    const td = /^(?:(\d+) days?, )?(\d+):(\d{2}):(\d{2})$/.exec(raw);
    if (td) return Number(td[1] ?? 0) * 1440 + Number(td[2]) * 60 + Number(td[3]) + Math.round(Number(td[4]) / 60);
    return Math.round(Number(raw) * 60); // Dezimalstunden
  };
  expect(v('G1')).toBe('QA Testerin');
  expect(v('I1')).toBe('Monat: November 2026');
  // Mo 09.11. → Zeile 11: zwei Blöcke, Lücke als Pause, Notiz
  expect(v('B11')).toBe('Mo');
  expect([v('C11'), v('D11'), v('F11'), v('G11')]).toEqual(['08:00:00', '12:00:00', '12:30:00', '17:00:00']);
  expect(Number(v('E11'))).toBe(30);
  expect(v('I11')).toBe(NOTE_MARKER);
  expect(minutes('H11')).toBe(510);
  // Di 10.11. → Zeile 12: pauschale Pause 30 min
  expect([v('C12'), v('D12')]).toEqual(['08:00:00', '17:00:00']);
  expect(v('H12')).toContain('TIME(0,30,0)');
  expect(minutes('H12')).toBe(510);
  // Mi 11.11. → Zeile 13: Urlaub
  expect(v('C13')).toBe('URLAUB');
  expect(minutes('H13')).toBeNull(); // Urlaub: keine Tagesarbeitszeit
  // Do 12.11. → Zeile 14: Nachtschicht mit Pause
  expect([v('C14'), v('D14')]).toEqual(['22:00:00', '06:00:00']);
  expect(Number(v('E14'))).toBe(30);
  expect(minutes('H14')).toBe(450);
  // Fr 13.11. → Zeile 15
  expect([v('C15'), v('D15')]).toEqual(['08:00:00', '11:00:00']);
  expect(minutes('H15')).toBe(180);
  // Sa 14.11. → Zeile 16: ohne Eintrag keine Zeiten
  expect(v('C16')).toBeNull();
  expect(v('H16') === null || minutes('H16') === 0).toBe(true);
}
