/**
 * Benutzer-DEKs: Erzeugen, Wrappen (AES-256-GCM unter Master Key), Laden, Löschen.
 *
 * Gespeichertes Format `wrapped_dek`: `w1.<masterKeyId>.<iv>.<ct||tag>` (base64url),
 * AAD = `dek:<userId>:<keyVersion>`. Die Spalte `master_key_id` spiegelt die ID für Statistik/Rotation.
 */
import { and, desc, eq } from 'drizzle-orm';
import { db, encryptionKeys, type DbOrTx, type Tx } from '../db';
import { DecryptionError } from './errors';
import { getCachedActiveVersion, getCachedKeys, invalidateUser, setCachedActiveVersion, setCachedKeys, type UserKeys } from './keyCache';
import { KEY_ID_PATTERN, getMasterKey, getMasterKeyRing } from './masterKeys';
import { HKDF_INFO, aesGcmDecrypt, aesGcmEncrypt, formatEnvelope, hkdf, parseEnvelope, randomKey } from './primitives';

export type Executor = DbOrTx;

export const WRAP_PREFIX = 'w1';

export type EncryptionKeyRow = typeof encryptionKeys.$inferSelect;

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

function exec(trx?: Executor): DbOrTx {
  return trx ?? db;
}

/** Legt den ersten DEK (Version 1) für einen neuen Benutzer an. */
export async function createUserKey(trx: Tx, userId: number): Promise<void> {
  assertUserId(userId);
  invalidateUser(userId);
  const [existing] = await trx.select({ id: encryptionKeys.id }).from(encryptionKeys).where(eq(encryptionKeys.userId, userId)).limit(1);
  if (existing) throw new Error(`Für Benutzer ${userId} existiert bereits ein Schlüssel.`);
  const dek = randomKey();
  const { wrapped, masterKeyId } = wrapDek(dek, userId, 1);
  dek.fill(0);
  await trx.insert(encryptionKeys).values({
    userId,
    keyVersion: 1,
    wrappedDek: wrapped,
    masterKeyId,
    status: 'active',
    createdAt: new Date(),
    rotatedAt: null,
  });
}

async function activeVersion(userId: number, trx?: Executor): Promise<number> {
  const cached = getCachedActiveVersion(userId);
  if (cached !== undefined) return cached;
  const [row] = await exec(trx)
    .select({ keyVersion: encryptionKeys.keyVersion })
    .from(encryptionKeys)
    .where(and(eq(encryptionKeys.userId, userId), eq(encryptionKeys.status, 'active')))
    .orderBy(desc(encryptionKeys.keyVersion))
    .limit(1);
  if (!row) throw new Error(`Kein aktiver Schlüssel für Benutzer ${userId} vorhanden.`);
  const v = Number(row.keyVersion);
  setCachedActiveVersion(userId, v);
  return v;
}

/** Abgeleitete Schlüssel einer bestimmten Version (auch retired). Fehlt sie ⇒ DecryptionError. */
export async function getUserKeys(userId: number, version: number, trx?: Executor): Promise<UserKeys> {
  const cached = getCachedKeys(userId, version);
  if (cached) return cached;
  const [row] = await exec(trx)
    .select({ wrappedDek: encryptionKeys.wrappedDek })
    .from(encryptionKeys)
    .where(and(eq(encryptionKeys.userId, userId), eq(encryptionKeys.keyVersion, version)))
    .limit(1);
  if (!row) throw new DecryptionError();
  const { dek } = unwrapDek(row.wrappedDek, userId, version);
  const keys = deriveUserKeys(dek, version);
  setCachedKeys(userId, keys);
  return keys;
}

export async function getActiveUserKeys(userId: number, trx?: Executor): Promise<UserKeys> {
  assertUserId(userId);
  return getUserKeys(userId, await activeVersion(userId, trx), trx);
}

/** Crypto-Shredding: löscht alle DEKs des Benutzers ⇒ seine Daten sind nicht mehr entschlüsselbar. */
export async function deleteUserKeys(trx: Tx, userId: number): Promise<void> {
  invalidateUser(userId);
  await trx.delete(encryptionKeys).where(eq(encryptionKeys.userId, userId));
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
  const rows = await db.select().from(encryptionKeys).where(eq(encryptionKeys.userId, userId)).orderBy(encryptionKeys.keyVersion);
  return rows.map((r) => ({
    version: Number(r.keyVersion),
    active: r.status === 'active',
    dek: unwrapDek(r.wrappedDek, userId, Number(r.keyVersion)).dek,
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
    const existing = await trx.select().from(encryptionKeys).where(eq(encryptionKeys.userId, userId)).for('update');
    const byVersion = new Map(existing.map((r) => [Number(r.keyVersion), r]));
    const plan: { version: number; dek: Buffer; replace: boolean }[] = [];
    for (const k of keys) {
      const row = byVersion.get(k.version);
      if (!row) {
        plan.push({ ...k, replace: false });
        continue;
      }
      let current: Buffer | null = null;
      try {
        current = unwrapDek(row.wrappedDek, userId, k.version).dek;
      } catch {
        current = null;
      }
      if (current === null) plan.push({ ...k, replace: true });
      else if (current.equals(k.dek)) unchanged++;
      else throw new KeyConflictError();
      current?.fill(0);
    }
    const now = new Date();
    const maxVersion = Math.max(0, ...existing.map((r) => Number(r.keyVersion)), ...keys.map((k) => k.version));
    for (const item of plan) {
      const { wrapped, masterKeyId } = wrapDek(item.dek, userId, item.version);
      const hasActive = existing.some((r) => r.status === 'active' && Number(r.keyVersion) !== item.version);
      const status = item.version === maxVersion && item.version === activeVersion && !hasActive ? 'active' : byVersion.get(item.version)?.status ?? 'retired';
      if (item.replace) {
        await trx.update(encryptionKeys)
          .set({ wrappedDek: wrapped, masterKeyId, status })
          .where(and(eq(encryptionKeys.userId, userId), eq(encryptionKeys.keyVersion, item.version)));
      } else {
        await trx.insert(encryptionKeys).values({
          userId, keyVersion: item.version, wrappedDek: wrapped, masterKeyId,
          status, createdAt: now, rotatedAt: null,
        });
      }
      restored++;
    }
    // Es muss genau eine aktive Version geben: die höchste vorhandene.
    const all = await trx.select().from(encryptionKeys).where(eq(encryptionKeys.userId, userId));
    if (!all.some((r) => r.status === 'active') && all.length > 0) {
      const top = Math.max(...all.map((r) => Number(r.keyVersion)));
      await trx.update(encryptionKeys).set({ status: 'active' }).where(and(eq(encryptionKeys.userId, userId), eq(encryptionKeys.keyVersion, top)));
    }
  });
  invalidateUser(userId);
  return { restored, unchanged };
}
