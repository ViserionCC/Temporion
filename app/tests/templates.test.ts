/** Excel-Vorlagen der Organisation: nur Administratoren verwalten, Benutzer wählen sie nur für den Export. */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RequestListener } from 'node:http';
import { closeDb, db, tbl } from '../src/server/db';
import { raw } from './rawdb';
import { Client, ORIGIN, createUser, day, makeApp, resetDatabase, setupAdmin } from './helpers';

const TEMPLATE = resolve(__dirname, '../../excel/templates/Arbeitszeitaufzeichnung_Vorlage.xlsx');
let app: RequestListener;
let admin: Client;
let a: Client;
let b: Client;
let id = '';
const NAME = 'MeineGeheimeVorlage';

async function upload(c: Client, file: Buffer, filename: string, name?: string) {
  const csrf = await c.ensureCsrf();
  let r = c.agent.post('/api/admin/templates').set('Origin', ORIGIN).set('X-CSRF-Token', csrf);
  if (name) r = r.field('name', name);
  return r.attach('file', file, filename);
}

beforeAll(async () => {
  await resetDatabase();
  app = makeApp();
  admin = await setupAdmin(app, 'admin');
  a = await createUser(app, admin, 'anna');
  b = await createUser(app, admin, 'bernd');
  await a.put('/api/days/2026-04-01', day({ intervals: [{ start: '08:00', end: '16:00' }], note: 'x' }));
});
afterAll(async () => { await closeDb(); });

const mapping = {
  sheetName: '',
  layout: 'sheetPerMonth',
  firstRow: 3,
  columns: { date: 'A', start1: 'C', end1: 'D', note: 'I' },
  headerCells: [{ cell: 'G1', kind: 'employeeName' }],
};

describe('Vorlagen der Organisation', () => {
  it('Upload durch den Administrator, verschlüsselt unter dem Systemschlüssel', async () => {
    const file = await readFile(TEMPLATE);
    const res = await upload(admin, file, 'x.xlsx', NAME);
    expect(res.status).toBe(201);
    id = res.body.template.id;
    expect(res.body.template.name).toBe(NAME);
    expect(res.body.template.hasMapping).toBe(false);
    const row = await raw(tbl('org_templates')).where({ id }).first();
    expect(row.payload_enc).not.toContain(NAME);
    expect(row.payload_enc.startsWith('s1.')).toBe(true);
    expect(row.file_enc.startsWith('s1.')).toBe(true);
    expect(Buffer.from(row.file_enc).includes(Buffer.from('PK\x03\x04'))).toBe(false);
  });

  it('Benutzer dürfen keine Vorlagen verwalten (403), Anonyme nicht einmal lesen (401)', async () => {
    const file = await readFile(TEMPLATE);
    expect((await upload(a, file, 'x.xlsx', 'Boese')).status).toBe(403);
    expect((await a.get('/api/admin/templates')).status).toBe(403);
    expect((await a.get(`/api/admin/templates/${id}`)).status).toBe(403);
    expect((await a.get(`/api/admin/templates/${id}/preview`)).status).toBe(403);
    expect((await a.put(`/api/admin/templates/${id}`, { name: 'x' })).status).toBe(403);
    expect((await a.delete(`/api/admin/templates/${id}`)).status).toBe(403);
    expect((await a.get('/api/admin/templates/default/file')).status).toBe(403);
    expect((await new Client(app).get('/api/templates')).status).toBe(401);
    expect((await new Client(app).get('/api/admin/templates')).status).toBe(401);
  });

  it('lehnt Nicht-Excel-Dateien ab', async () => {
    expect((await upload(admin, Buffer.from('kein excel'), 'x.xlsx')).status).toBe(400);
    expect((await upload(admin, Buffer.from('kein excel'), 'x.txt')).status).toBe(400);
  });

  it('Vorschau liefert Blätter und Raster', async () => {
    const r = await admin.get(`/api/admin/templates/${id}/preview`);
    expect(r.status).toBe(200);
    expect(r.body.sheets.length).toBeGreaterThan(0);
    expect(r.body.grid.length).toBeGreaterThan(0);
  });

  it('Ohne Zuordnung ist die Vorlage für Benutzer weder sichtbar noch exportierbar', async () => {
    expect((await admin.get('/api/admin/templates')).body.templates).toHaveLength(1);
    expect((await a.get('/api/templates')).body.templates).toEqual([]);
    expect((await a.get(`/api/export?mode=month&year=2026&month=4&templateId=${id}`)).status).toBe(400);
  });

  it('ungültige Zuordnung wird abgelehnt', async () => {
    expect((await admin.put(`/api/admin/templates/${id}`, { mapping: { ...mapping, firstRow: 0 } })).status).toBe(400);
    expect((await admin.put(`/api/admin/templates/${id}`, { mapping: { ...mapping, columns: { date: 'A1' } } })).status).toBe(400);
    expect((await admin.put(`/api/admin/templates/${id}`, { userId: 1 })).status).toBe(400);
  });

  it('Mit Zuordnung sehen alle Benutzer die Vorlage und exportieren damit (nur ihre eigenen Daten)', async () => {
    const put = await admin.put(`/api/admin/templates/${id}`, { mapping });
    expect(put.status).toBe(200);
    expect(put.body.template.hasMapping).toBe(true);
    for (const c of [a, b]) {
      const list = (await c.get('/api/templates')).body.templates;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id, name: NAME, hasMapping: true });
      expect(list[0].mapping).toBeUndefined(); // Zuordnung und Datei gehen nicht an Benutzer
    }
    const dl = (c: Client) => c.agent.get(`/api/export?mode=month&year=2026&month=4&templateId=${id}`).set('Origin', ORIGIN).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (x: Buffer) => chunks.push(x));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    const ex = await dl(a);
    expect(ex.status).toBe(200);
    expect((ex.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect((await dl(b)).status).toBe(200);
  });

  it('Standardvorlage: Download nur für Administratoren, unverändertes Original', async () => {
    const r = await admin.get('/api/admin/templates/default/file');
    expect(r.status).toBe(200);
    expect(String(r.headers['content-disposition'])).toContain('Arbeitszeitaufzeichnung_Vorlage.xlsx');
    expect(String(r.headers['content-type'])).toContain('spreadsheetml');
  });

  it('Löschen entfernt die Vorlage für alle', async () => {
    expect((await admin.delete(`/api/admin/templates/${id}`)).status).toBe(204);
    expect((await admin.get('/api/admin/templates')).body.templates).toEqual([]);
    expect((await a.get('/api/templates')).body.templates).toEqual([]);
    expect((await a.get(`/api/export?mode=month&year=2026&month=4&templateId=${id}`)).status).toBe(404);
  });
});
