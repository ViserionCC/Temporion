/** Eigene Excel-Vorlagen: Upload, Verschlüsselung, Zuordnung, Export, Mandantentrennung. */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { db, tbl } from '../src/db/knex';
import { Client, ORIGIN, createUser, day, makeApp, resetDatabase, setupAdmin } from './helpers';

const TEMPLATE = resolve(__dirname, '../../excel/templates/Arbeitszeitaufzeichnung_Vorlage.xlsx');
let app: Express;
let a: Client;
let b: Client;
let id = '';
const NAME = 'MeineGeheimeVorlage';

async function upload(c: Client, file: Buffer, filename: string, name?: string) {
  const csrf = await c.ensureCsrf();
  let r = c.agent.post('/api/templates').set('Origin', ORIGIN).set('X-CSRF-Token', csrf);
  if (name) r = r.field('name', name);
  return r.attach('file', file, filename);
}

beforeAll(async () => {
  await resetDatabase();
  app = makeApp();
  const admin = await setupAdmin(app, 'admin');
  a = await createUser(app, admin, 'anna');
  b = await createUser(app, admin, 'bernd');
  await a.put('/api/days/2026-04-01', day({ intervals: [{ start: '08:00', end: '16:00' }], note: 'x' }));
});
afterAll(async () => { await db.destroy(); });

const mapping = {
  sheetName: '',
  layout: 'sheetPerMonth',
  firstRow: 3,
  columns: { date: 'A', start1: 'C', end1: 'D', note: 'I' },
  headerCells: [{ cell: 'G1', kind: 'employeeName' }],
};

describe('Eigene Vorlagen', () => {
  it('Upload, Details und verschlüsselte Ablage', async () => {
    const file = await readFile(TEMPLATE);
    const res = await upload(a, file, 'x.xlsx', NAME);
    expect(res.status).toBe(201);
    id = res.body.template.id;
    expect(res.body.template.name).toBe(NAME);
    expect(res.body.template.hasMapping).toBe(false);
    const row = await db(tbl('export_templates')).where({ id }).first();
    expect(row.payload_enc).not.toContain(NAME);
    expect(row.file_enc.startsWith('v1.')).toBe(true);
    expect(Buffer.from(row.file_enc).includes(Buffer.from('PK\x03\x04'))).toBe(false);
  });

  it('lehnt Nicht-Excel-Dateien ab', async () => {
    expect((await upload(a, Buffer.from('kein excel'), 'x.xlsx')).status).toBe(400);
    expect((await upload(a, Buffer.from('kein excel'), 'x.txt')).status).toBe(400);
  });

  it('Vorschau liefert Blätter und Raster', async () => {
    const r = await a.get(`/api/templates/${id}/preview`);
    expect(r.status).toBe(200);
    expect(r.body.sheets.length).toBeGreaterThan(0);
    expect(r.body.grid.length).toBeGreaterThan(0);
  });

  it('Export ohne Zuordnung wird abgelehnt, mit Zuordnung entsteht eine xlsx', async () => {
    expect((await a.get(`/api/export?mode=month&year=2026&month=4&templateId=${id}`)).status).toBe(400);
    const put = await a.put(`/api/templates/${id}`, { mapping });
    expect(put.status).toBe(200);
    expect(put.body.template.hasMapping).toBe(true);
    const ex = await a.agent.get(`/api/export?mode=month&year=2026&month=4&templateId=${id}`).set('Origin', ORIGIN).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(ex.status).toBe(200);
    expect((ex.body as Buffer).subarray(0, 2).toString()).toBe('PK');
  });

  it('ungültige Zuordnung wird abgelehnt', async () => {
    expect((await a.put(`/api/templates/${id}`, { mapping: { ...mapping, firstRow: 0 } })).status).toBe(400);
    expect((await a.put(`/api/templates/${id}`, { mapping: { ...mapping, columns: { date: 'A1' } } })).status).toBe(400);
    expect((await a.put(`/api/templates/${id}`, { userId: 1 })).status).toBe(400);
  });

  it('Benutzer B sieht, ändert, exportiert und löscht Vorlage von A nicht', async () => {
    expect((await b.get('/api/templates')).body.templates).toEqual([]);
    expect((await b.get(`/api/templates/${id}`)).status).toBe(404);
    expect((await b.get(`/api/templates/${id}/preview`)).status).toBe(404);
    expect((await b.put(`/api/templates/${id}`, { name: 'x' })).status).toBe(404);
    expect((await b.get(`/api/export?mode=year&year=2026&templateId=${id}`)).status).toBe(404);
    expect((await b.delete(`/api/templates/${id}`)).status).toBe(404);
    expect((await a.get(`/api/templates/${id}`)).status).toBe(200);
  });

  it('Löschen entfernt die Vorlage', async () => {
    expect((await a.delete(`/api/templates/${id}`)).status).toBe(204);
    expect((await a.get('/api/templates')).body.templates).toEqual([]);
  });
});
