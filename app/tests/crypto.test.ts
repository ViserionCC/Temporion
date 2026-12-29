/**
 * Tests des Crypto-Moduls. DB-Tests arbeiten ausschließlich mit Präfix "test_" (setup-env)
 * und löschen nur selbst angelegte Benutzer (CASCADE ⇒ Schlüssel).
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getConfig, resetConfigCache } from '../src/server/config';
import { closeDb, db, tbl } from '../src/server/db';
import { raw } from './rawdb';
import { runMigrations } from '../src/server/db/migrate';
import {
  DecryptionError,
  blindIndex,
  createUserKey,
  decryptForUser,
  deleteUserKeys,
  encryptForUser,
  getEncryptionStatus,
  initCrypto,
  registerReencryptHook,
  resetCryptoState,
  rotateMasterKey,
  rotateUserDek,
  systemBlindIndex,
  systemBlindIndexAll,
  systemDecrypt,
  systemEncrypt,
} from '../src/server/crypto/index';
import { decodeMasterKey, parsePreviousKeys } from '../src/server/crypto/masterKeys';

const ORIGINAL_ENV = {
  MASTER_KEY: process.env.MASTER_KEY,
  MASTER_KEY_ID: process.env.MASTER_KEY_ID,
  MASTER_KEYS_PREVIOUS: process.env.MASTER_KEYS_PREVIOUS,
};

function setKeys(env: { MASTER_KEY?: string; MASTER_KEY_ID?: string; MASTER_KEYS_PREVIOUS?: string }): void {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
  resetCryptoState();
}

function restoreKeys(): void {
  setKeys({ ...ORIGINAL_ENV, MASTER_KEYS_PREVIOUS: ORIGINAL_ENV.MASTER_KEYS_PREVIOUS ?? '' });
}

/** Kippt ein Bit in Segment `idx` des Envelopes (Byte `pos`, negativ = vom Ende). */
function tamper(envelope: string, idx: number, pos = 0): string {
  const parts = envelope.split('.');
  const buf = Buffer.from(parts[idx]!, 'base64url');
  const p = pos < 0 ? buf.length + pos : pos;
  buf[p] = buf[p]! ^ 0x01;
  parts[idx] = buf.toString('base64url');
  return parts.join('.');
}

describe('Master-Key-Konfiguration', () => {
  afterAll(restoreKeys);

  it('akzeptiert genau 32 Byte Base64', () => {
    expect(decodeMasterKey(randomBytes(32).toString('base64'), 'MASTER_KEY')).toHaveLength(32);
  });

  it('lehnt zu kurze, zu lange und ungültige Keys mit klarer Meldung ab', () => {
    expect(() => decodeMasterKey(randomBytes(16).toString('base64'), 'MASTER_KEY')).toThrow(/genau 32 Byte/);
    expect(() => decodeMasterKey(randomBytes(48).toString('base64'), 'MASTER_KEY')).toThrow(/genau 32 Byte/);
    expect(() => decodeMasterKey('kein base64 !!', 'MASTER_KEY')).toThrow(/kein gültiges Base64/);
    expect(() => decodeMasterKey('', 'MASTER_KEY')).toThrow(/leer/);
  });

  it('Fehlermeldung enthält kein Schlüsselmaterial', () => {
    const short = randomBytes(31).toString('base64');
    try {
      decodeMasterKey(short, 'MASTER_KEY');
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain(short);
    }
  });

  it('initCrypto wirft bei falschem/zu kurzem MASTER_KEY', () => {
    setKeys({ MASTER_KEY: Buffer.alloc(16, 1).toString('base64') });
    expect(() => initCrypto()).toThrow(/32 Byte/);
    setKeys({ MASTER_KEY: 'abc' });
    expect(() => initCrypto()).toThrow(/Base64/);
    restoreKeys();
    expect(() => initCrypto()).not.toThrow();
  });

  it('parst MASTER_KEYS_PREVIOUS und erkennt Formatfehler', () => {
    const a = randomBytes(32).toString('base64');
    const b = randomBytes(32).toString('base64');
    expect(parsePreviousKeys(` k0:${a} , old-1:${b},`).map((x) => x.id)).toEqual(['k0', 'old-1']);
    expect(() => parsePreviousKeys('ohneDoppelpunkt')).toThrow(/Format/);
    expect(() => parsePreviousKeys(`k 1:${a}`)).toThrow(/Schlüssel-ID/);
    expect(() => parsePreviousKeys(`k0:${randomBytes(8).toString('base64')}`)).toThrow(/32 Byte/);
  });
});

describe('Systemverschlüsselung', () => {
  beforeAll(() => {
    restoreKeys();
    initCrypto();
  });

  it('Roundtrip und Format s1.<masterKeyId>.<iv>.<ct||tag>', () => {
    const env = systemEncrypt('geheim@example.at', 'users:email');
    const parts = env.split('.');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('s1');
    expect(parts[1]).toBe(getConfig().MASTER_KEY_ID);
    expect(Buffer.from(parts[2]!, 'base64url')).toHaveLength(12);
    expect(Buffer.from(parts[3]!, 'base64url').length).toBe(Buffer.byteLength('geheim@example.at') + 16);
    expect(env).not.toContain('geheim');
    expect(systemDecrypt(env, 'users:email')).toBe('geheim@example.at');
  });

  it('eigener IV pro Verschlüsselung', () => {
    const a = systemEncrypt('x', 'aad');
    const b = systemEncrypt('x', 'aad');
    expect(a).not.toBe(b);
    expect(a.split('.')[2]).not.toBe(b.split('.')[2]);
  });

  it('erkennt Manipulation von IV, Ciphertext, Tag, AAD und Format', () => {
    const env = systemEncrypt('bind-pw', 'ldap_settings:ldap');
    expect(() => systemDecrypt(tamper(env, 2), 'ldap_settings:ldap')).toThrow(DecryptionError);
    expect(() => systemDecrypt(tamper(env, 3, 0), 'ldap_settings:ldap')).toThrow(DecryptionError);
    expect(() => systemDecrypt(tamper(env, 3, -1), 'ldap_settings:ldap')).toThrow(DecryptionError);
    expect(() => systemDecrypt(env, 'ldap_settings:ad')).toThrow(DecryptionError);
    expect(() => systemDecrypt(env.replace(/^s1/, 'v1'), 'ldap_settings:ldap')).toThrow(DecryptionError);
    expect(() => systemDecrypt(env.split('.').slice(0, 3).join('.'), 'ldap_settings:ldap')).toThrow(DecryptionError);
    expect(() => systemDecrypt(env.replace(/^s1\.[^.]+/, 's1.unbekannt'), 'ldap_settings:ldap')).toThrow(DecryptionError);
  });

  it('DecryptionError verrät keinen Inhalt', () => {
    const env = systemEncrypt('SuperGeheim', 'a');
    try {
      systemDecrypt(env, 'b');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(DecryptionError);
      expect((e as Error).message).not.toContain('SuperGeheim');
    }
  });

  it('systemBlindIndex ist deterministisch, zweckgebunden und hex', () => {
    const h = systemBlindIndex('a@b.at', 'email');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(systemBlindIndex('a@b.at', 'email')).toBe(h);
    expect(systemBlindIndex('a@b.at', 'external')).not.toBe(h);
    expect(systemBlindIndexAll('a@b.at', 'email')[0]).toBe(h);
  });
});

describe('Benutzerverschlüsselung (DB)', () => {
  const created: number[] = [];
  let roleId: number;
  let userA: number;
  let userB: number;

  async function createUser(withKey = true): Promise<number> {
    const name = `sec_test_${randomBytes(6).toString('hex')}`;
    const [id] = await raw(tbl('users')).insert({
      username: name,
      username_lower: name,
      role_id: roleId,
      auth_source: 'local',
      active: true,
    });
    created.push(Number(id));
    if (withKey) await db.transaction((trx) => createUserKey(trx, Number(id)));
    return Number(id);
  }

  beforeAll(async () => {
    restoreKeys();
    initCrypto();
    await runMigrations();
    const role = await raw(tbl('roles')).where({ name: 'user' }).first('id');
    roleId = Number(role.id);
    userA = await createUser();
    userB = await createUser();
  });

  afterAll(async () => {
    registerReencryptHook(null);
    restoreKeys();
    if (created.length) await raw(tbl('users')).whereIn('id', created).delete();
    await closeDb();
  });

  it('Roundtrip mit Format v1.<keyVersion>.<iv>.<ct||tag>', async () => {
    const data = { date: '2026-03-02', note: 'Projekt X – Überstunden', breakMode: 'none', breakMinutes: 30 };
    const env = await encryptForUser(userA, data, `work_entries:${userA}:r1`);
    expect(env).toMatch(/^v1\.1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    expect(env).not.toContain('Projekt');
    expect(await decryptForUser(userA, env, `work_entries:${userA}:r1`)).toEqual(data);
  });

  it('jeder Datensatz erhält einen eigenen IV', async () => {
    const ivs = new Set<string>();
    for (let i = 0; i < 20; i++) ivs.add((await encryptForUser(userA, { i: 1 }, 'x')).split('.')[2]!);
    expect(ivs.size).toBe(20);
  });

  it('erkennt Manipulation von IV, Ciphertext, Tag und AAD', async () => {
    const aad = `absences:${userA}:r2`;
    const env = await encryptForUser(userA, { type: 'vacation' }, aad);
    await expect(decryptForUser(userA, tamper(env, 2), aad)).rejects.toBeInstanceOf(DecryptionError);
    await expect(decryptForUser(userA, tamper(env, 3, 0), aad)).rejects.toBeInstanceOf(DecryptionError);
    await expect(decryptForUser(userA, tamper(env, 3, -1), aad)).rejects.toBeInstanceOf(DecryptionError);
    await expect(decryptForUser(userA, env, `absences:${userA}:r3`)).rejects.toBeInstanceOf(DecryptionError);
    await expect(decryptForUser(userA, env.replace(/^v1\.1\./, 'v1.7.'), aad)).rejects.toBeInstanceOf(DecryptionError);
    await expect(decryptForUser(userA, 'kein-envelope', aad)).rejects.toBeInstanceOf(DecryptionError);
  });

  it('Benutzer B kann Envelope von A nicht entschlüsseln (andere DEK)', async () => {
    const aad = 'user_settings:shared:settings'; // gleiche AAD, um nur die DEK zu testen
    const env = await encryptForUser(userA, { theme: 'dark' }, aad);
    await expect(decryptForUser(userB, env, aad)).rejects.toBeInstanceOf(DecryptionError);
  });

  it('Vertauschen von Chiffraten zwischen Datensätzen schlägt fehl (AAD-Bindung)', async () => {
    const e1 = await encryptForUser(userA, { start: '08:00' }, `work_intervals:${userA}:id-1`);
    const e2 = await encryptForUser(userA, { start: '12:00' }, `work_intervals:${userA}:id-2`);
    await expect(decryptForUser(userA, e2, `work_intervals:${userA}:id-1`)).rejects.toBeInstanceOf(DecryptionError);
    await expect(decryptForUser(userA, e1, `work_intervals:${userA}:id-2`)).rejects.toBeInstanceOf(DecryptionError);
    await expect(decryptForUser(userA, e1, `work_entries:${userA}:id-1`)).rejects.toBeInstanceOf(DecryptionError);
  });

  it('blindIndex: deterministisch pro Benutzer, verschieden zwischen Benutzern', async () => {
    const a1 = await blindIndex(userA, '2026-03-02', 'day');
    expect(a1).toMatch(/^[0-9a-f]{64}$/);
    expect(await blindIndex(userA, '2026-03-02', 'day')).toBe(a1);
    expect(await blindIndex(userB, '2026-03-02', 'day')).not.toBe(a1);
    expect(await blindIndex(userA, '2026-03-03', 'day')).not.toBe(a1);
  });

  it('createUserKey lehnt zweiten Schlüssel ab; encryptForUser ohne Schlüssel wirft', async () => {
    await expect(db.transaction((trx) => createUserKey(trx, userA))).rejects.toThrow(/bereits/);
    const noKey = await createUser(false);
    await expect(encryptForUser(noKey, {}, 'x')).rejects.toThrow(/Kein aktiver Schlüssel/);
  });

  it('deleteUserKeys (Crypto-Shredding) invalidiert auch den Cache', async () => {
    const u = await createUser();
    const env = await encryptForUser(u, { a: 1 }, 'x');
    expect(await decryptForUser(u, env, 'x')).toEqual({ a: 1 }); // Cache befüllt
    await db.transaction((trx) => deleteUserKeys(trx, u));
    await expect(decryptForUser(u, env, 'x')).rejects.toBeInstanceOf(DecryptionError);
  });

  it('Transaktion: Schlüssel innerhalb derselben Transaktion nutzbar', async () => {
    const u = await createUser(false);
    await db.transaction(async (trx) => {
      await createUserKey(trx, u);
      const env = await encryptForUser(u, { s: 1 }, 'user_settings', trx);
      expect(await decryptForUser(u, env, 'user_settings', trx)).toEqual({ s: 1 });
    });
  });

  it('DEK-Rotation: neue Version aktiv, alte Daten weiter lesbar, Hook wird aufgerufen', async () => {
    const u = await createUser();
    const oldEnv = await encryptForUser(u, { v: 'alt' }, 'r');
    const oldIdx = await blindIndex(u, '2026-01-01', 'day');
    await expect(rotateUserDek(u)).rejects.toThrow(/Hook/);

    const calls: Array<{ userId: number; oldVersion: number; newVersion: number }> = [];
    let reencrypted = '';
    registerReencryptHook(async (trx, userId, ctx) => {
      calls.push({ userId, ...ctx });
      const plain = await decryptForUser(userId, oldEnv, 'r', trx);
      reencrypted = await encryptForUser(userId, plain, 'r', trx);
    });
    const ctx = await rotateUserDek(u);
    expect(ctx).toEqual({ oldVersion: 1, newVersion: 2 });
    expect(calls).toEqual([{ userId: u, oldVersion: 1, newVersion: 2 }]);
    expect(reencrypted.startsWith('v1.2.')).toBe(true);
    expect(await decryptForUser(u, reencrypted, 'r')).toEqual({ v: 'alt' });
    expect(await decryptForUser(u, oldEnv, 'r')).toEqual({ v: 'alt' }); // retired Version bleibt lesbar
    expect((await encryptForUser(u, 1, 'r')).startsWith('v1.2.')).toBe(true);
    expect(await blindIndex(u, '2026-01-01', 'day')).not.toBe(oldIdx);
    const rows = await raw(tbl('encryption_keys')).where({ user_id: u }).orderBy('key_version');
    expect(rows.map((r) => [r.key_version, r.status])).toEqual([
      [1, 'retired'],
      [2, 'active'],
    ]);
    expect(rows[0].rotated_at).not.toBeNull();

    // Hook wirft ⇒ komplette Rotation wird zurückgerollt
    registerReencryptHook(async () => {
      throw new Error('Hook-Fehler');
    });
    await expect(rotateUserDek(u)).rejects.toThrow('Hook-Fehler');
    expect(await raw(tbl('encryption_keys')).where({ user_id: u }).count({ c: '*' }).first()).toMatchObject({ c: 2 });
    expect((await encryptForUser(u, 1, 'r')).startsWith('v1.2.')).toBe(true);
    registerReencryptHook(null);
  });

  it('Master-Key-Rotation: alter Key in MASTER_KEYS_PREVIOUS ⇒ lesbar; nach Rotation nur neuer Key nötig', async () => {
    const original = { key: process.env.MASTER_KEY!, id: process.env.MASTER_KEY_ID! };
    const u = await createUser();
    const env = await encryptForUser(u, { geheim: 42 }, `work_entries:${u}:x`);
    const sysEnv = systemEncrypt('user@example.at', 'users:email');
    await raw(tbl('users'))
      .where({ id: u })
      .update({ email_enc: sysEnv, email_hash: systemBlindIndex('user@example.at', 'email') });

    const newKey = randomBytes(32).toString('base64');
    const newId = 'rot-test';
    try {
      // 1) neuer Key aktiv, alter als previous ⇒ Daten weiter lesbar
      setKeys({ MASTER_KEY: newKey, MASTER_KEY_ID: newId, MASTER_KEYS_PREVIOUS: `${original.id}:${original.key}` });
      initCrypto();
      expect(await decryptForUser(u, env, `work_entries:${u}:x`)).toEqual({ geheim: 42 });
      expect(systemDecrypt(sysEnv, 'users:email')).toBe('user@example.at');
      const before = await getEncryptionStatus();
      expect(before.activeMasterKeyId).toBe(newId);
      expect(before.previousMasterKeyIds).toEqual([original.id]);
      expect(before.keysOnOldMaster).toBeGreaterThan(0);

      // 2) Rotation (nur eigene Testbenutzer) – idempotent
      const r1 = await rotateMasterKey({ onlyUserIds: [u] });
      expect(r1).toMatchObject({ rewrappedKeys: 1, alreadyCurrent: 0, systemReencrypted: 1, emailHashesUpdated: 1 });
      const r2 = await rotateMasterKey({ onlyUserIds: [u] });
      expect(r2).toMatchObject({ rewrappedKeys: 0, alreadyCurrent: 1, systemReencrypted: 0, emailHashesUpdated: 0 });
      const row = await raw(tbl('encryption_keys')).where({ user_id: u }).first();
      expect(row.master_key_id).toBe(newId);
      expect(row.wrapped_dek.startsWith(`w1.${newId}.`)).toBe(true);

      // 3) nur noch neuer Key konfiguriert ⇒ alles lesbar, E-Mail-Index passt zum neuen Key
      setKeys({ MASTER_KEY: newKey, MASTER_KEY_ID: newId, MASTER_KEYS_PREVIOUS: '' });
      initCrypto();
      expect(await decryptForUser(u, env, `work_entries:${u}:x`)).toEqual({ geheim: 42 });
      const user = await raw(tbl('users')).where({ id: u }).first();
      expect(systemDecrypt(user.email_enc, 'users:email')).toBe('user@example.at');
      expect(user.email_hash).toBe(systemBlindIndex('user@example.at', 'email'));
      // alter System-Envelope ist ohne alten Key nicht mehr lesbar
      expect(() => systemDecrypt(sysEnv, 'users:email')).toThrow(DecryptionError);

      // 4) Gegenprobe: nur alter Key ⇒ rotierter DEK nicht entpackbar
      setKeys({ MASTER_KEY: original.key, MASTER_KEY_ID: original.id, MASTER_KEYS_PREVIOUS: '' });
      await expect(decryptForUser(u, env, `work_entries:${u}:x`)).rejects.toBeInstanceOf(DecryptionError);
    } finally {
      // Zurückrotieren, damit der Testbenutzer wieder zum Standard-Key passt
      setKeys({ MASTER_KEY: original.key, MASTER_KEY_ID: original.id, MASTER_KEYS_PREVIOUS: `${newId}:${newKey}` });
      await rotateMasterKey({ onlyUserIds: [u] });
      restoreKeys();
    }
    expect(await decryptForUser(u, env, `work_entries:${u}:x`)).toEqual({ geheim: 42 });
  });

  it('Master-Key-Rotation erfasst auch Vorlagen der Organisation (org_templates)', async () => {
    const original = { key: process.env.MASTER_KEY!, id: process.env.MASTER_KEY_ID! };
    const id = randomBytes(18).toString('hex').slice(0, 36);
    const aadP = `org_templates:${id}:payload`;
    const aadF = `org_templates:${id}:file`;
    await raw(tbl('org_templates')).insert({
      id,
      payload_enc: systemEncrypt(JSON.stringify({ name: 'Rotationsvorlage', mapping: null }), aadP),
      file_enc: systemEncrypt('QUJD', aadF),
    });
    const newKey = randomBytes(32).toString('base64');
    const newId = 'rot-tpl';
    try {
      setKeys({ MASTER_KEY: newKey, MASTER_KEY_ID: newId, MASTER_KEYS_PREVIOUS: `${original.id}:${original.key}` });
      initCrypto();
      const r = await rotateMasterKey();
      expect(r.systemReencrypted).toBeGreaterThanOrEqual(2);
      // nur noch der neue Key konfiguriert ⇒ Vorlage (Zuordnung und Datei) bleibt lesbar
      setKeys({ MASTER_KEY: newKey, MASTER_KEY_ID: newId, MASTER_KEYS_PREVIOUS: '' });
      initCrypto();
      const row = await raw(tbl('org_templates')).where({ id }).first();
      expect(JSON.parse(systemDecrypt(row.payload_enc, aadP)).name).toBe('Rotationsvorlage');
      expect(systemDecrypt(row.file_enc, aadF)).toBe('QUJD');
    } finally {
      setKeys({ MASTER_KEY: original.key, MASTER_KEY_ID: original.id, MASTER_KEYS_PREVIOUS: `${newId}:${newKey}` });
      initCrypto();
      await rotateMasterKey();
      restoreKeys();
      await raw(tbl('org_templates')).where({ id }).delete();
    }
  });

  it('getEncryptionStatus liefert Vertragsstruktur', async () => {
    const s = await getEncryptionStatus();
    expect(s.algorithm).toBe('AES-256-GCM');
    expect(s.activeMasterKeyId).toBe(getConfig().MASTER_KEY_ID);
    expect(Array.isArray(s.previousMasterKeyIds)).toBe(true);
    expect(s.userKeys).toBeGreaterThanOrEqual(2);
    expect(typeof s.keysOnOldMaster).toBe('number');
  });
});
