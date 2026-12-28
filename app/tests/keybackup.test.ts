/** Schlüsselsicherung: Download/Wiederherstellung der eigenen DEKs. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RequestListener } from 'node:http';
import { closeDb, db, tbl } from '../src/server/db';
import { raw } from './rawdb';
import { resetCryptoState } from '../src/server/crypto';
import { Client, PASSWORD, createUser, day, makeApp, resetDatabase, setupAdmin } from './helpers';

let app: RequestListener;
let admin: Client;
let a: Client;
let b: Client;
const PASS = 'Eine-lange-Test-Passphrase-42';
const PW = PASSWORD;

beforeAll(async () => {
  await resetDatabase();
  app = makeApp();
  admin = await setupAdmin(app, 'admin');
  a = await createUser(app, admin, 'anna');
  b = await createUser(app, admin, 'bernd');
  await a.put('/api/days/2026-04-01', day({ intervals: [{ start: '08:00', end: '16:00' }], note: 'geheim' }));
});
afterAll(async () => { await closeDb(); });

async function backup(c: Client, extra: object = {}) {
  return c.post('/api/keys/backup', { passphrase: PASS, passphraseConfirm: PASS, password: PW, ...extra });
}

describe('Schlüsselsicherung', () => {
  it('lehnt falsches Passwort und zu kurze Passphrase ab', async () => {
    expect((await backup(a, { password: 'falsch-falsch-1' })).status).toBe(400);
    expect((await backup(a, { passphrase: 'kurz', passphraseConfirm: 'kurz' })).status).toBe(400);
    expect((await backup(a, { passphraseConfirm: 'anders-anders-1' })).status).toBe(400);
  });

  it('Sicherung enthält keine Klartext-Schlüssel und lässt sich wiederherstellen (Schlüssel gelöscht)', async () => {
    const res = await backup(a);
    expect(res.status).toBe(200);
    const file = res.body;
    expect(file.format).toBe('azb-key-backup');
    expect(file.userId).toBe(a.user!.id);
    const row = await raw(tbl('encryption_keys')).where({ user_id: a.user!.id }).first();
    expect(JSON.stringify(file)).not.toContain(row.wrapped_dek);

    await raw(tbl('encryption_keys')).where({ user_id: a.user!.id }).delete(); // Verlust des Schlüssels
    resetCryptoState();
    expect((await a.get('/api/days/2026-04-01')).status).toBeGreaterThanOrEqual(500);

    const r = await a.post('/api/keys/restore', { file, passphrase: PASS, password: PW });
    expect(r.status).toBe(200);
    expect(r.body.restored).toBe(1);
    const back = await a.get('/api/days/2026-04-01');
    expect(back.status).toBe(200);
    expect(back.body.record.note).toBe('geheim');
  });

  it('falsche Passphrase, manipulierte Datei und fremdes Konto werden abgelehnt', async () => {
    const file = (await backup(a)).body;
    expect((await a.post('/api/keys/restore', { file, passphrase: 'falsche-passphrase-1', password: PW })).status).toBe(400);
    const tampered = { ...file, ct: file.ct.slice(0, -2) + (file.ct.endsWith('AA') ? 'BB' : 'AA') };
    expect((await a.post('/api/keys/restore', { file: tampered, passphrase: PASS, password: PW })).status).toBe(400);
    const other = await b.post('/api/keys/restore', { file, passphrase: PASS, password: PW });
    expect(other.status).toBe(403);
  });

  it('bereits vorhandener identischer Schlüssel ⇒ unverändert; abweichender wird nie überschrieben', async () => {
    const file = (await backup(a)).body;
    const same = await a.post('/api/keys/restore', { file, passphrase: PASS, password: PW });
    expect(same.status).toBe(200);
    expect(same.body).toEqual({ restored: 0, unchanged: 1 });
    // Sicherung von B, auf A umgeschrieben, kann nicht eingespielt werden (userId-Bindung via AAD)
    const fileB = (await backup(b)).body;
    const forged = await a.post('/api/keys/restore', { file: { ...fileB, userId: a.user!.id }, passphrase: PASS, password: PW });
    expect(forged.status).toBe(400);
  });

  it('erfordert Anmeldung', async () => {
    const anon = new Client(app);
    expect((await anon.post('/api/keys/backup', { passphrase: PASS, passphraseConfirm: PASS })).status).toBe(401);
  });
});
