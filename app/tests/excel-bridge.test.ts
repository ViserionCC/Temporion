/**
 * Tests der Node-Brücke zum Python-Excel-Modul (ohne Datenbank).
 * Voraussetzung: Python 3 mit openpyxl (PYTHON_BIN, Standard "python").
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import request from 'supertest';
import { buildDaySummaries, DEFAULT_SETTINGS, type DayRecord } from '@azb/shared';
import { generateExport, parseImport, type ExcelBridgeOptions } from '../src/server/excel/bridge';
import { contentDisposition, resolveExportRange, summariesToMonths } from '../src/server/excel/mapping';
import { AppError } from '../src/server/errors';
import { exportRouter } from '../src/server/routes/export';
import { importRouter } from '../src/server/routes/import';
import { errorHandler } from '../src/server/middleware/error';
import type { AppEnv } from '../src/server/http/ctx';
import { createImportFile, OLD_FILE_2026 } from './import-file';
import * as daysService from '../src/server/services/days';
import * as auditService from '../src/server/services/audit';

// Services ohne Datenbank (nur für die Router-Tests)
vi.mock('../src/server/services/days', () => ({ listDayRecords: vi.fn(), upsertDay: vi.fn(), getDayRecord: vi.fn() }));
vi.mock('../src/server/services/settings', async () => {
  const { DEFAULT_SETTINGS: d } = await import('@azb/shared');
  return { getUserSettings: vi.fn(async () => ({ ...d, employeeName: 'Erika Muster' })) };
});
vi.mock('../src/server/services/audit', () => ({ audit: vi.fn(async () => undefined) }));

const root = resolve(import.meta.dirname, '../..');
// Eigenes Temp-Basisverzeichnis: prüft das Aufräumen unabhängig von parallel laufenden Prozessen
const tmpRoot = mkdtempSync(resolve(tmpdir(), 'azb-excel-test-'));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));
const opts: ExcelBridgeOptions = {
  tmpRoot,
  pythonBin: process.env.PYTHON_BIN || 'python',
  templatePath: resolve(root, 'excel/templates/Arbeitszeitaufzeichnung_Vorlage.xlsx'),
  excelDir: resolve(root, 'excel'),
};

const tempDirs = () => readdirSync(tmpRoot).length;

function record(date: string, partial: Partial<DayRecord>): DayRecord {
  return {
    date, intervals: [], breakMode: 'none', breaks: [], breakMinutes: 0, note: '', absence: null,
    updatedAt: new Date().toISOString(), ...partial,
  };
}

describe('excel mapping', () => {
  it('bildet Zeitraum und Dateinamen', () => {
    expect(resolveExportRange({ mode: 'month', year: 2026, month: 2 })).toMatchObject({
      from: '2026-02-01', to: '2026-02-28', fileName: 'Arbeitszeitaufzeichnung_2026-02.xlsx',
    });
    expect(resolveExportRange({ mode: 'year', year: 2026 }).fileName).toBe('Arbeitszeitaufzeichnung_2026.xlsx');
    expect(resolveExportRange({ mode: 'range', from: '2026-01-01', to: '2026-03-31' }).fileName).toBe(
      'Arbeitszeitaufzeichnung_2026-01-01_bis_2026-03-31.xlsx',
    );
    expect(resolveExportRange({ mode: 'all' }, ['2026-03-18', '2025-03-18'])).toMatchObject({
      from: '2025-03-01', to: '2026-03-31', fileName: 'Arbeitszeitaufzeichnung_gesamt.xlsx',
    });
    expect(() => resolveExportRange({ mode: 'range', from: '2026-02-01', to: '2026-01-01' })).toThrow(AppError);
    expect(() => resolveExportRange({ mode: 'range', from: '2000-01-01', to: '2030-01-01' })).toThrow(AppError);
    expect(() => resolveExportRange({ mode: 'all' }, [])).toThrow(AppError);
  });

  it('gruppiert Tage nach Monat und übernimmt Berechnungen aus @azb/shared', () => {
    const records = [
      record('2026-03-18', { intervals: [{ start: '08:00', end: '12:00' }, { start: '12:30', end: '16:30' }], note: 'A' }),
      record('2026-04-01', { absence: { type: 'vacation', creditedMinutes: null, note: '' } }),
    ];
    const s = buildDaySummaries('2026-03-30', '2026-04-02', records, DEFAULT_SETTINGS, '2026-12-14');
    const months = summariesToMonths(buildDaySummaries('2026-03-18', '2026-03-18', records, DEFAULT_SETTINGS, '2026-12-14').concat(s));
    expect(months.map((m) => [m.year, m.month, m.days.length])).toEqual([[2026, 3, 3], [2026, 4, 2]]);
    expect(months[0].days[0]).toMatchObject({ date: '2026-03-18', hasRecord: true, netMinutes: 480, actualMinutes: 480, note: 'A' });
    // Mi 1.4.2026: Sollzeit 8:00 -> Gutschrift 480
    expect(months[1].days[0].absence).toEqual({ type: 'vacation', creditedMinutes: 480, note: '' });
    expect(months[1].days[1].hasRecord).toBe(false);
  });

  it('Content-Disposition mit ASCII-Fallback', () => {
    expect(contentDisposition('Arbeitszeitaufzeichnung_2026.xlsx')).toContain('filename="Arbeitszeitaufzeichnung_2026.xlsx"');
  });
});

describe('excel bridge (Python)', () => {
  it('erzeugt eine xlsx und räumt Temp-Dateien auf; Rundreise über parseImport', async () => {
    const before = tempDirs();
    expect(before).toBe(0);
    const records = [
      record('2026-03-18', { intervals: [{ start: '08:00', end: '12:00' }, { start: '12:30', end: '16:30' }] }),
      record('2026-03-19', { intervals: [{ start: '22:00', end: '02:00' }] }),
      record('2026-03-27', { absence: { type: 'vacation', creditedMinutes: 330, note: '' } }),
      record('2026-03-30', { absence: { type: 'doctor', creditedMinutes: null, note: '' } }),
    ];
    const summaries = buildDaySummaries('2026-03-01', '2026-04-30', records, DEFAULT_SETTINGS, '2026-12-14');
    const buf = await generateExport({ employeeName: 'Test Person', months: summariesToMonths(summaries) }, opts);
    expect(buf.subarray(0, 2).toString('latin1')).toBe('PK');
    expect(buf.length).toBeGreaterThan(5000);
    expect(tempDirs()).toBe(before);

    const parsed = await parseImport(buf, opts);
    const byDate = Object.fromEntries(parsed.days.map((d) => [d.date, d.input]));
    expect(byDate['2026-03-18'].intervals).toEqual([{ start: '08:00', end: '12:00' }, { start: '12:30', end: '16:30' }]);
    expect(byDate['2026-03-19'].intervals).toEqual([{ start: '22:00', end: '02:00' }]);
    // Urlaub: H bleibt leer -> Gutschrift = Sollzeit des Tages
    expect(byDate['2026-03-27'].absence).toEqual({ type: 'vacation', creditedMinutes: null, note: '' });
    expect(byDate['2026-03-30'].absence?.type).toBe('doctor');
    expect(byDate['2026-03-30'].absence?.creditedMinutes).toBeGreaterThan(0);
    // Ostermontag 6.4.2026 ohne Eintrag wird als FEIERTAG ausgegeben
    expect(byDate['2026-04-06'].absence?.type).toBe('holiday');
    expect(tempDirs()).toBe(before);
  });

  it.skipIf(!existsSync(OLD_FILE_2026))('liest die echte Alt-Datei', async () => {
    const parsed = await parseImport(readFileSync(OLD_FILE_2026), opts);
    const day = parsed.days.find((d) => d.date === '2026-03-18');
    expect(day?.input.intervals).toEqual([{ start: '08:00', end: '12:00' }, { start: '12:30', end: '16:30' }]);
    expect(day?.input.breakMode).toBe('none');
    expect(parsed.warnings.length).toBeGreaterThan(0);
  });

  it('lehnt ungültige Dateien mit 400 ab', async () => {
    await expect(parseImport(Buffer.from('kein excel'), opts)).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    const corrupt = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(100, 1)]);
    const err = await parseImport(corrupt, opts).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(400);
    expect((err as AppError).message).not.toMatch(/Traceback|\\|\//);
  });

  it('meldet fehlendes Python bzw. Timeout als internen Fehler', async () => {
    await expect(
      generateExport({ employeeName: '', months: [{ year: 2026, month: 1, days: [] }] }, { ...opts, pythonBin: 'python-gibt-es-nicht-xyz' }),
    ).rejects.toMatchObject({ status: 500, code: 'INTERNAL' });
    await expect(
      parseImport(await createImportFile(), { ...opts, timeoutMs: 1 }),
    ).rejects.toMatchObject({ status: 500, code: 'INTERNAL' });
    // auch nach Abbruch keine Dateien zurücklassen (Windows: Prozess kann die Datei kurz noch halten)
    await new Promise((r) => setTimeout(r, 1000));
    expect(readdirSync(tmpRoot).flatMap((d) => readdirSync(resolve(tmpRoot, d)))).toEqual([]);
  });
});


describe('excel routes (Services gemockt)', () => {
  const hono = new Hono<AppEnv>();
  hono.use('*', async (c, next) => {
    c.set('ctx', { ip: '127.0.0.1', user: { id: 7, username: 'u', email: 'u@example.test', role: 'user', authSource: 'local' } });
    await next();
  });
  hono.route('/api/export', exportRouter);
  hono.route('/api/import', importRouter);
  hono.onError(errorHandler);
  const app = getRequestListener(hono.fetch);

  const listDayRecords = vi.mocked(daysService.listDayRecords);
  const upsertDay = vi.mocked(daysService.upsertDay);
  const audit = vi.mocked(auditService.audit);
  const binary = (res: NodeJS.ReadableStream & { setEncoding: (e: string) => void; on: Function }, cb: (e: Error | null, b: Buffer) => void) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  };

  beforeEach(() => {
    listDayRecords.mockReset();
    upsertDay.mockReset();
    audit.mockClear();
  });

  it('GET /export?mode=month liefert xlsx mit Dateinamen', async () => {
    listDayRecords.mockResolvedValue([
      record('2026-03-18', { intervals: [{ start: '08:00', end: '12:00' }, { start: '12:30', end: '16:30' }] }),
    ]);
    const res = await request(app).get('/api/export?mode=month&year=2026&month=3').buffer(true).parse(binary as never);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect(res.headers['content-disposition']).toContain('Arbeitszeitaufzeichnung_2026-03.xlsx');
    expect(res.headers['cache-control']).toBe('no-store');
    expect((res.body as Buffer).subarray(0, 2).toString('latin1')).toBe('PK');
    expect(listDayRecords).toHaveBeenCalledWith(7, '2026-03-01', '2026-03-31');
    expect(audit).toHaveBeenCalledWith(expect.anything(), 'export', undefined, expect.objectContaining({ mode: 'month', sheets: 1 }));
    const parsed = await parseImport(res.body as Buffer, opts);
    expect(parsed.days.find((d) => d.date === '2026-03-18')?.input.intervals).toHaveLength(2);
  });

  it('GET /export validiert Parameter und mode=all ohne Daten', async () => {
    expect((await request(app).get('/api/export?mode=foo')).status).toBe(400);
    expect((await request(app).get('/api/export?mode=month&year=2026&month=13')).status).toBe(400);
    const r = await request(app).get('/api/export?mode=range&from=2026-03-01&to=2026-02-01');
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
    listDayRecords.mockResolvedValue([]);
    const all = await request(app).get('/api/export?mode=all');
    expect(all.status).toBe(404);
    expect(all.body.error.code).toBe('NOT_FOUND');
  });

  it('GET /export?mode=year und mode=all liefern passende Dateinamen', async () => {
    listDayRecords.mockResolvedValue([record('2025-12-30', { note: 'x' }), record('2026-01-02', { note: 'y' })]);
    const y = await request(app).get('/api/export?mode=year&year=2026').buffer(true).parse(binary as never);
    expect(y.headers['content-disposition']).toContain('Arbeitszeitaufzeichnung_2026.xlsx');
    const a = await request(app).get('/api/export?mode=all').buffer(true).parse(binary as never);
    expect(a.status).toBe(200);
    expect(a.headers['content-disposition']).toContain('Arbeitszeitaufzeichnung_gesamt.xlsx');
    expect(audit).toHaveBeenLastCalledWith(expect.anything(), 'export', undefined,
      { mode: 'all', sheets: 2, custom: false });
  });

  it('POST /import/preview prüft Datei und markiert vorhandene Tage', async () => {
    listDayRecords.mockResolvedValue([record('2026-03-18', {})]);
    const file = await createImportFile();
    const res = await request(app).post('/api/import/preview').attach('file', file, 'import.xlsx');
    expect(res.status).toBe(200);
    const d18 = res.body.days.find((d: { date: string }) => d.date === '2026-03-18');
    expect(d18.exists).toBe(true);
    expect(res.body.days.find((d: { date: string }) => d.date === '2026-03-19').exists).toBe(false);
    expect(Array.isArray(res.body.warnings)).toBe(true);

    // Vorschau-Tage unverändert an /commit zurückschicken (inkl. exists)
    upsertDay.mockImplementation(async (_u, date, input) => ({ ...input, date, updatedAt: '' }));
    const commit = await request(app).post('/api/import/commit').send({ days: res.body.days, overwrite: false });
    expect(commit.status).toBe(200);
    expect(commit.body.skipped).toBe(1);
    expect(commit.body.imported).toBe(res.body.days.length - 1);
    expect(commit.body.errors).toEqual([]);

    const wrongExt = await request(app).post('/api/import/preview').attach('file', file, 'daten.xls');
    expect(wrongExt.status).toBe(400);
    const noPk = await request(app).post('/api/import/preview').attach('file', Buffer.from('hallo welt'), 'x.xlsx');
    expect(noPk.status).toBe(400);
    const none = await request(app).post('/api/import/preview');
    expect(none.status).toBe(400);
    const big = await request(app).post('/api/import/preview').attach('file', Buffer.alloc(5 * 1024 * 1024 + 10, 0x50), 'gross.xlsx');
    expect(big.status).toBe(400);
    expect(big.body.error.message).toContain('5 MB');
  });

  it('POST /import/commit überspringt vorhandene Tage ohne overwrite', async () => {
    listDayRecords.mockResolvedValue([record('2026-03-18', {})]);
    upsertDay.mockImplementation(async (_u, date, input) => {
      if (date === '2026-03-20') throw new AppError(409, 'CONFLICT', 'Überschneidung.');
      return { ...input, date, updatedAt: '' };
    });
    const input = { intervals: [{ start: '08:00', end: '12:00' }], breakMode: 'none', breaks: [], breakMinutes: 0, note: '', absence: null };
    const body = { overwrite: false, days: ['2026-03-18', '2026-03-19', '2026-03-20'].map((date) => ({ date, input })) };
    const res = await request(app).post('/api/import/commit').send(body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ imported: 1, skipped: 1, errors: ['20.03.2026: Überschneidung.'] });
    expect(upsertDay).toHaveBeenCalledTimes(2);

    const res2 = await request(app).post('/api/import/commit').send({ ...body, overwrite: true });
    expect(res2.body.imported).toBe(2);
    expect(upsertDay).toHaveBeenCalledTimes(5);

    const bad = await request(app).post('/api/import/commit').send({ days: [{ date: '2026-02-30', input }], overwrite: false });
    expect(bad.status).toBe(400);
  });
});
