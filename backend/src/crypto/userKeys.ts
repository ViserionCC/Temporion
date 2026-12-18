/**
 * Benutzer-DEKs: Erzeugen, Wrappen (AES-256-GCM unter Master Key), Laden, Löschen.
 *
 * Gespeichertes Format `wrapped_dek`: `w1.<masterKeyId>.<iv>.<ct||tag>` (base64url),
 * AAD = `dek:<userId>:<keyVersion>`. Die Spalte `master_key_id` spiegelt die ID für Statistik/Rotation.
 */
import type { Knex } from 'knex';
import { db, tbl } from '../db/knex';
import { DecryptionError } from './errors';
import { getCachedActiveVersion, getCachedKeys, invalidateUser, setCachedActiveVersion, setCachedKeys, type UserKeys } from './keyCache';
import { KEY_ID_PATTERN, getMasterKey, getMasterKeyRing } from './masterKeys';
import { HKDF_INFO, aesGcmDecrypt, aesGcmEncrypt, formatEnvelope, hkdf, parseEnvelope, randomKey } from './primitives';

export type Executor = Knex | Knex.Transaction;

export const WRAP_PREFIX = 'w1';

export interface EncryptionKeyRow {
  id: number;
  user_id: number;
  key_version: number;
  wrapped_dek: string;
  master_key_id: string;
  status: 'active' | 'retired';
}

export function dekAad(userId: number, keyVersion: number): string {
  return `dek:${userId}:${keyVersion}`;
}

/** Wrappt einen DEK mit dem aktiven Master Key. */
export function wrapDek(dek: Buffer, userId: number, keyVersion: number): { wrapped: string; masterKeyId: string } {
  const ring = getMasterKeyRing();
  const { iv, ct } = aesGcmEncrypt(ring.active.key, dek, dekAad(userId, keyVersion));
  return { wrapped: formatEnvelope(WRAP_PREFIX, ring.activeId, iv, ct), masterKeyId: ring.activeId };
}

/** Entpackt einen DEK; der Master Key wird anhand der ID im Envelope gewählt (auch alte Keys). */
export function unwrapDek(wrapped: string, userId: number, keyVersion: number): { dek: Buffer; masterKeyId: string } {
  const env = parseEnvelope(wrapped, WRAP_PREFIX, KEY_ID_PATTERN);
  const mk = getMasterKey(env.keyRef);
  if (!mk) {
    throw new DecryptionError(
      `Master Key "${env.keyRef}" ist nicht konfiguriert (MASTER_KEY_ID / MASTER_KEYS_PREVIOUS prüfen).`,
    );
  }
  return { dek: aesGcmDecrypt(mk.key, env.iv, env.ct, dekAad(userId, keyVersion)), masterKeyId: env.keyRef };
}

function deriveUserKeys(dek: Buffer, version: number): UserKeys {
  const keys = { version, encKey: hkdf(dek, HKDF_INFO.userEnc), idxKey: hkdf(dek, HKDF_INFO.userIdx) };
  dek.fill(0);
  return keys;
}

function exec(trx?: Executor): Executor {
  return trx ?? db;
}

/** Legt den ersten DEK (Version 1) für einen neuen Benutzer an. */
export async function createUserKey(trx: Knex.Transaction, userId: number): Promise<void> {
  assertUserId(userId);
  invalidateUser(userId);
  const existing = await trx(tbl('encryption_keys')).where({ user_id: userId }).first('id');
  if (existing) throw new Error(`Für Benutzer ${userId} existiert bereits ein Schlüssel.`);
  const dek = randomKey();
  const { wrapped, masterKeyId } = wrapDek(dek, userId, 1);
  dek.fill(0);
  await trx(tbl('encryption_keys')).insert({
    user_id: userId,
    key_version: 1,
    wrapped_dek: wrapped,
    master_key_id: masterKeyId,
    status: 'active',
    created_at: new Date(),
    rotated_at: null,
  });
}

async function activeVersion(userId: number, trx?: Executor): Promise<number> {
  const cached = getCachedActiveVersion(userId);
  if (cached !== undefined) return cached;
  const row = await exec(trx)(tbl('encryption_keys'))
    .where({ user_id: userId, status: 'active' })
    .orderBy('key_version', 'desc')
    .first('key_version');
  if (!row) throw new Error(`Kein aktiver Schlüssel für Benutzer ${userId} vorhanden.`);
  const v = Number(row.key_version);
  setCachedActiveVersion(userId, v);
  return v;
}

/** Abgeleitete Schlüssel einer bestimmten Version (auch retired). Fehlt sie ⇒ DecryptionError. */
export async function getUserKeys(userId: number, version: number, trx?: Executor): Promise<UserKeys> {
  const cached = getCachedKeys(userId, version);
  if (cached) return cached;
  const row = (await exec(trx)(tbl('encryption_keys'))
    .where({ user_id: userId, key_version: version })
    .first('wrapped_dek')) as Pick<EncryptionKeyRow, 'wrapped_dek'> | undefined;
  if (!row) throw new DecryptionError();
  const { dek } = unwrapDek(row.wrapped_dek, userId, version);
  const keys = deriveUserKeys(dek, version);
  setCachedKeys(userId, keys);
  return keys;
}

export async function getActiveUserKeys(userId: number, trx?: Executor): Promise<UserKeys> {
  assertUserId(userId);
  return getUserKeys(userId, await activeVersion(userId, trx), trx);
}

/** Crypto-Shredding: löscht alle DEKs des Benutzers ⇒ seine Daten sind nicht mehr entschlüsselbar. */
export async function deleteUserKeys(trx: Knex.Transaction, userId: number): Promise<void> {
  invalidateUser(userId);
  await trx(tbl('encryption_keys')).where({ user_id: userId }).delete();
  invalidateUser(userId);
}

export function assertUserId(userId: number): void {
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('Ungültige Benutzer-ID.');
}

/** Roh-DEK einer Version für die Schlüsselsicherung. Aufrufer muss den Puffer nach Gebrauch nullen. */
export interface RawDek {
  version: number;
  active: boolean;
  dek: Buffer;
}

/** Alle DEKs (aktiv + retired) des Benutzers im Klartext – nur für die vom Benutzer ausgelöste Sicherung. */
export async function exportUserDeks(userId: number): Promise<RawDek[]> {
  assertUserId(userId);
  const rows = (await db(tbl('encryption_keys')).where({ user_id: userId }).orderBy('key_version')) as EncryptionKeyRow[];
  return rows.map((r) => ({
    version: Number(r.key_version),
    active: r.status === 'active',
    dek: unwrapDek(r.wrapped_dek, userId, Number(r.key_version)).dek,
  }));
}

export class KeyConflictError extends Error {}

/**
 * Stellt DEKs aus einer Sicherung wieder her (unter dem aktuellen Master Key neu gewrappt).
 * Vorhandene, entschlüsselbare Versionen mit anderem Inhalt ⇒ KeyConflictError (nichts wird überschrieben).
 * Nicht entschlüsselbare Versionen (z. B. Master Key verloren) werden ersetzt.
 */
export async function importUserDeks(
  userId: number,
  keys: { version: number; dek: Buffer }[],
  activeVersion: number,
): Promise<{ restored: number; unchanged: number }> {
  assertUserId(userId);
  let restored = 0;
  let unchanged = 0;
  await db.transaction(async (trx) => {
    const existing = (await trx(tbl('encryption_keys')).where({ user_id: userId }).forUpdate()) as EncryptionKeyRow[];
    const byVersion = new Map(existing.map((r) => [Number(r.key_version), r]));
    const plan: { version: number; dek: Buffer; replace: boolean }[] = [];
    for (const k of keys) {
      const row = byVersion.get(k.version);
      if (!row) {
        plan.push({ ...k, replace: false });
        continue;
      }
      let current: Buffer | null = null;
      try {
        current = unwrapDek(row.wrapped_dek, userId, k.version).dek;
      } catch {
        current = null;
      }
      if (current === null) plan.push({ ...k, replace: true });
      else if (current.equals(k.dek)) unchanged++;
      else throw new KeyConflictError();
      current?.fill(0);
    }
    const now = new Date();
    const maxVersion = Math.max(0, ...existing.map((r) => Number(r.key_version)), ...keys.map((k) => k.version));
    for (const item of plan) {
      const { wrapped, masterKeyId } = wrapDek(item.dek, userId, item.version);
      const hasActive = existing.some((r) => r.status === 'active' && Number(r.key_version) !== item.version);
      const status = item.version === maxVersion && item.version === activeVersion && !hasActive ? 'active' : byVersion.get(item.version)?.status ?? 'retired';
      if (item.replace) {
        await trx(tbl('encryption_keys')).where({ user_id: userId, key_version: item.version })
          .update({ wrapped_dek: wrapped, master_key_id: masterKeyId, status });
      } else {
        await trx(tbl('encryption_keys')).insert({
          user_id: userId, key_version: item.version, wrapped_dek: wrapped, master_key_id: masterKeyId,
          status, created_at: now, rotated_at: null,
        });
      }
      restored++;
    }
    // Es muss genau eine aktive Version geben: die höchste vorhandene.
    const all = (await trx(tbl('encryption_keys')).where({ user_id: userId })) as EncryptionKeyRow[];
    if (!all.some((r) => r.status === 'active') && all.length > 0) {
      const top = Math.max(...all.map((r) => Number(r.key_version)));
      await trx(tbl('encryption_keys')).where({ user_id: userId, key_version: top }).update({ status: 'active' });
    }
  });
  invalidateUser(userId);
  return { restored, unchanged };
}
