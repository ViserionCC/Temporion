/** Mehrere Unternehmen: Trennung der Vorlagen, Rechte der Organisationsadmins, Verwaltung durch Systemadministratoren. */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { RequestListener } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb } from '../src/server/db';
import { Client, ORIGIN, createUser, makeApp, resetDatabase, setupAdmin } from './helpers';

const TEMPLATE = resolve(__dirname, '../../excel/templates/Arbeitszeitaufzeichnung_Vorlage.xlsx');
const mapping = { sheetName: '', layout: 'sheetPerMonth', firstRow: 3, columns: { date: 'A', start1: 'C' }, headerCells: [] };

let app: RequestListener;
let file: Buffer;
let admin: Client;
let chefA: Client;
let userA: Client;
let userB: Client;
let chefB: Client;
let free: Client;
let orgA = 0;
let orgB = 0;
const tpl: Record<'all' | 'a' | 'b', string> = { all: '', a: '', b: '' };

async function upload(c: Client, name: string, organizationId?: number) {
  let r = c.agent.post('/api/admin/templates').set('Origin', ORIGIN).set('X-CSRF-Token', await c.ensureCsrf()).field('name', name);
  if (organizationId !== undefined) r = r.field('organizationId', String(organizationId));
  return r.attach('file', file, 'x.xlsx');
}
const names = async (c: Client, url: string) => ((await c.get(url)).body.templates as Array<{ name: string }>).map((t) => t.name).sort();
const exportWith = (c: Client, id: string) => c.get(`/api/export?mode=month&year=2026&month=4&templateId=${id}`);
const patchUser = (c: Client, body: unknown) => admin.patch(`/api/admin/users/${c.user!.id}`, body);

beforeAll(async () => {
  await resetDatabase();
  app = makeApp();
  file = await readFile(TEMPLATE);
  admin = await setupAdmin(app, 'admin');
  chefA = await createUser(app, admin, 'chefa');
  userA = await createUser(app, admin, 'anna');
  chefB = await createUser(app, admin, 'chefb');
  userB = await createUser(app, admin, 'bernd');
  free = await createUser(app, admin, 'frei');
  orgA = (await admin.post('/api/admin/organizations', { name: 'Alpha GmbH' })).body.id;
  orgB = (await admin.post('/api/admin/organizations', { name: 'Beta AG' })).body.id;
  for (const [c, organizationId, role] of [[chefA, orgA, 'org_admin'], [userA, orgA, 'user'], [chefB, orgB, 'org_admin'], [userB, orgB, 'user']] as const) {
    expect((await patchUser(c, { organizationId, role })).status).toBe(200);
  }
});
afterAll(async () => { await closeDb(); });

describe('Vorlagen je Unternehmen', () => {
  it('Organisationsadmins legen Vorlagen nur im eigenen Unternehmen an, der Systemadmin für alle', async () => {
    const all = await upload(admin, 'Gemeinsam');
    const a = await upload(chefA, 'Nur A');
    const b = await upload(admin, 'Nur B', orgB);
    expect([all.status, a.status, b.status]).toEqual([201, 201, 201]);
    expect([all, a, b].map((r) => r.body.template.organizationId)).toEqual([null, orgA, orgB]);
    [tpl.all, tpl.a, tpl.b] = [all, a, b].map((r) => r.body.template.id);
    expect((await upload(chefA, 'Fremd', orgB)).status).toBe(403);
    expect((await upload(admin, 'Unbekannt', 9999)).status).toBe(400);
    expect((await upload(admin, 'Kaputt', NaN)).status).toBe(400);
    expect((await upload(userA, 'Benutzer')).status).toBe(403);
    expect((await admin.put(`/api/admin/templates/${tpl.all}`, { mapping })).status).toBe(200);
    expect((await chefA.put(`/api/admin/templates/${tpl.a}`, { mapping })).status).toBe(200);
    expect((await chefB.put(`/api/admin/templates/${tpl.b}`, { mapping })).status).toBe(200);
  });

  it('jeder sieht im Export nur gemeinsame Vorlagen und die des eigenen Unternehmens', async () => {
    expect(await names(userA, '/api/templates')).toEqual(['Gemeinsam', 'Nur A']);
    expect(await names(userB, '/api/templates')).toEqual(['Gemeinsam', 'Nur B']);
    expect(await names(free, '/api/templates')).toEqual(['Gemeinsam']);
  });

  it('Export mit einer fremden Vorlage ist nicht möglich, auch wenn die ID bekannt ist', async () => {
    expect((await exportWith(userA, tpl.a)).status).toBe(200);
    expect((await exportWith(userA, tpl.all)).status).toBe(200);
    for (const c of [userB, chefB, free]) expect((await exportWith(c, tpl.a)).status).toBe(404);
    expect((await exportWith(userA, tpl.b)).status).toBe(404);
  });

  it('Organisationsadmins sehen und ändern weder fremde noch gemeinsame Vorlagen', async () => {
    expect(await names(chefA, '/api/admin/templates')).toEqual(['Nur A']);
    expect(await names(admin, '/api/admin/templates')).toEqual(['Gemeinsam', 'Nur A', 'Nur B']);
    for (const id of [tpl.b, tpl.all]) {
      expect((await chefA.get(`/api/admin/templates/${id}`)).status).toBe(404);
      expect((await chefA.get(`/api/admin/templates/${id}/preview`)).status).toBe(404);
      expect((await chefA.put(`/api/admin/templates/${id}`, { name: 'x' })).status).toBe(404);
      expect((await chefA.delete(`/api/admin/templates/${id}`)).status).toBe(404);
    }
    expect(await names(admin, '/api/admin/templates')).toEqual(['Gemeinsam', 'Nur A', 'Nur B']);
  });
});

describe('Rechte', () => {
  it('Organisationsadmins haben sonst keinen Zugriff auf die Administration', async () => {
    for (const p of ['users', 'organizations', 'system', 'system/info', 'features', 'audit-logs', 'ldap', 'templatesx', 'templates/../users']) {
      expect((await chefA.get(`/api/admin/${p}`)).status, p).toBe(403);
    }
    expect((await chefA.patch(`/api/admin/users/${chefA.user!.id}`, { role: 'admin' })).status).toBe(403);
    expect((await chefA.patch(`/api/admin/users/${userA.user!.id}`, { role: 'org_admin' })).status).toBe(403);
    expect((await chefA.post('/api/admin/organizations', { name: 'X' })).status).toBe(403);
    expect((await chefA.put('/api/admin/branding', { accentColor: null })).status).toBe(403);
  });

  it('die Rolle braucht ein Unternehmen und wandert beim Wechsel nicht mit', async () => {
    expect((await patchUser(free, { role: 'org_admin' })).status).toBe(400);
    expect((await patchUser(chefA, { organizationId: orgB })).status).toBe(400);
    expect((await patchUser(chefA, { organizationId: null })).status).toBe(400);
    expect((await patchUser(free, { organizationId: 9999 })).status).toBe(400);
    expect((await patchUser(free, {})).status).toBe(400);
  });

  it('entzogene Rolle wirkt sofort', async () => {
    expect((await patchUser(chefB, { role: 'user' })).status).toBe(200);
    expect((await chefB.get('/api/admin/templates')).status).toBe(403);
  });

  it('der letzte Administrator kann nicht zum Organisationsadmin werden', async () => {
    expect((await patchUser(free, { role: 'admin' })).status).toBe(200);
    // Bei zwei Administratoren erlaubt, danach ist "frei" der letzte
    const id = admin.user!.id;
    expect((await free.patch(`/api/admin/users/${id}`, { organizationId: orgA, role: 'org_admin' })).status).toBe(200);
    expect((await free.patch(`/api/admin/users/${free.user!.id}`, { role: 'org_admin' })).status).toBe(403);
    expect((await free.patch(`/api/admin/users/${id}`, { role: 'admin' })).status).toBe(200);
  });
});

describe('Unternehmen verwalten', () => {
  it('Name eindeutig, umbenennen, unzulässige Zeichen', async () => {
    expect((await admin.post('/api/admin/organizations', { name: 'Alpha GmbH' })).status).toBe(409);
    expect((await admin.post('/api/admin/organizations', { name: '  ' })).status).toBe(400);
    expect((await admin.post('/api/admin/organizations', { name: '<b>' })).status).toBe(400);
    expect((await admin.put(`/api/admin/organizations/${orgB}`, { name: 'Alpha GmbH' })).status).toBe(409);
    expect((await admin.put(`/api/admin/organizations/${orgB}`, { name: 'Beta SE' })).body).toMatchObject({ name: 'Beta SE', userCount: 2, templateCount: 1 });
    expect((await admin.put('/api/admin/organizations/9999', { name: 'Neu' })).status).toBe(404);
  });

  it('löschen erst ohne Benutzer; eigene Vorlagen gehen mit, andere bleiben', async () => {
    expect((await admin.delete(`/api/admin/organizations/${orgB}`)).status).toBe(409);
    for (const c of [chefB, userB]) await patchUser(c, { organizationId: null });
    expect((await admin.delete(`/api/admin/organizations/${orgB}`)).status).toBe(204);
    expect((await admin.delete(`/api/admin/organizations/${orgB}`)).status).toBe(404);
    expect(await names(admin, '/api/admin/templates')).toEqual(['Gemeinsam', 'Nur A']);
  });
});
