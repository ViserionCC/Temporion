/**
 * Öffentliche Schnittstelle des Crypto-Moduls (Vertrag: docs/ARCHITECTURE.md, Abschnitt 4).
 *
 * Schlüsselhierarchie:
 *   MASTER_KEY (ENV) ──AES-256-GCM-Wrap──▶ DEK pro Benutzer (encryption_keys)
 *        │                                   ├─ HKDF "azb-enc" ▶ Datenschlüssel (Envelope v1)
 *        │                                   └─ HKDF "azb-idx" ▶ Blind-Index-Schlüssel (day_key)
 *        ├─ HKDF "azb-system-enc" ▶ Systemschlüssel (Envelope s1: E-Mail, LDAP-Bind-Passwort)
 *        └─ HKDF "azb-system-idx" ▶ System-Blind-Index (email_hash)
 */
import type { Knex } from 'knex';
import type { SystemInfo } from '@azb/shared';
import { db, tbl } from '../db/knex';
import { DecryptionError } from './errors';
import { clearKeyCache } from './keyCache';
import { getMasterKeyRing, resetMasterKeyRing } from './masterKeys';
import { aesGcmDecrypt, aesGcmEncrypt, formatEnvelope, hmacHex, parseEnvelope } from './primitives';
import { systemDecrypt, systemEncrypt } from './system';
import { getActiveUserKeys, getUserKeys } from './userKeys';

export { DecryptionError, CryptoConfigError } from './errors';
export { createUserKey, deleteUserKeys, exportUserDeks, importUserDeks, KeyConflictError } from './userKeys';
export { systemEncrypt, systemDecrypt, systemBlindIndex, systemBlindIndexAll } from './system';
export {
  rotateMasterKey,
  rotateUserDek,
  registerReencryptHook,
  type ReencryptAllForUser,
  type ReencryptContext,
  type MasterKeyRotationResult,
} from './rotation';

export const USER_PREFIX = 'v1';
const VERSION_PATTERN = /^[1-9][0-9]{0,8}$/;

/** Validiert die Schlüsselkonfiguration und führt einen Selbsttest durch. Wirft bei Fehlern. */
export function initCrypto(): void {
  resetMasterKeyRing();
  clearKeyCache();
  getMasterKeyRing();
  const probe = systemEncrypt('selftest', 'crypto:selftest');
  if (systemDecrypt(probe, 'crypto:selftest') !== 'selftest') throw new Error('Krypto-Selbsttest fehlgeschlagen.');
}

/** Verschlüsselt `JSON.stringify(data)` mit dem aktiven DEK des Benutzers. */
export async function encryptForUser(userId: number, data: unknown, aad: string, trx?: Knex.Transaction): Promise<string> {
  const json = JSON.stringify(data);
  if (json === undefined) throw new TypeError('encryptForUser: Daten sind nicht JSON-serialisierbar.');
  const keys = await getActiveUserKeys(userId, trx);
  const { iv, ct } = aesGcmEncrypt(keys.encKey, Buffer.from(json, 'utf8'), aad);
  return formatEnvelope(USER_PREFIX, keys.version, iv, ct);
}

/** Entschlüsselt einen v1-Envelope; die DEK-Version wird dem Envelope entnommen. */
export async function decryptForUser<T = unknown>(
  userId: number,
  envelope: string,
  aad: string,
  trx?: Knex.Transaction,
): Promise<T> {
  const env = parseEnvelope(envelope, USER_PREFIX, VERSION_PATTERN);
  const keys = await getUserKeys(userId, Number(env.keyRef), trx);
  const plain = aesGcmDecrypt(keys.encKey, env.iv, env.ct, aad);
  try {
    return JSON.parse(plain.toString('utf8')) as T;
  } catch {
    throw new DecryptionError();
  } finally {
    plain.fill(0);
  }
}

/** HMAC-SHA256 (hex) mit dem Blind-Index-Schlüssel des aktiven DEK. */
export async function blindIndex(userId: number, value: string, purpose: string, trx?: Knex.Transaction): Promise<string> {
  const keys = await getActiveUserKeys(userId, trx);
  return hmacHex(keys.idxKey, purpose, value);
}

export async function getEncryptionStatus(): Promise<SystemInfo['encryption']> {
  const ring = getMasterKeyRing();
  const t = tbl('encryption_keys');
  const [all, old] = await Promise.all([
    db(t).count<{ c: number | string }[]>({ c: '*' }),
    db(t).whereNot('master_key_id', ring.activeId).count<{ c: number | string }[]>({ c: '*' }),
  ]);
  return {
    algorithm: 'AES-256-GCM',
    activeMasterKeyId: ring.activeId,
    previousMasterKeyIds: [...ring.previousIds],
    userKeys: Number(all[0]?.c ?? 0),
    keysOnOldMaster: Number(old[0]?.c ?? 0),
  };
}

/** Nur für Tests: verwirft Schlüsselring und Cache (z. B. nach Änderung von process.env). */
export function resetCryptoState(): void {
  resetMasterKeyRing();
  clearKeyCache();
}
