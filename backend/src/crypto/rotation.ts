/**
 * Schlüsselrotation.
 *
 * 1) Master-Key-Rotation (`rotateMasterKey`, Script `npm run rotate-master-key -w backend`):
 *    - Alle DEKs, die noch unter einem alten Master Key gewrappt sind, werden mit dem aktiven
 *      Master Key neu gewrappt (DEK selbst bleibt gleich ⇒ Nutzdaten müssen NICHT neu verschlüsselt werden).
 *    - System-Envelopes (E-Mail, LDAP-Bind-Passwort) werden neu verschlüsselt und `email_hash` neu
 *      berechnet (der System-Blind-Index hängt am aktiven Master Key).
 *    - Eine Transaktion, idempotent (bereits rotierte Einträge werden übersprungen).
 *
 * 2) DEK-Rotation pro Benutzer (`rotateUserDek`): neue `key_version`, alte Version → `retired`
 *    (bleibt zum Entschlüsseln erhalten). Das Neuverschlüsseln der Datensätze erledigt ein Service
 *    über den Hook `reencryptAllForUser` (siehe `registerReencryptHook`).
 */
import type { Knex } from 'knex';
import { db, tbl } from '../db/knex';
import { clearKeyCache, invalidateUser } from './keyCache';
import { getMasterKeyRing } from './masterKeys';
import { randomKey } from './primitives';
import { systemBlindIndex, systemDecrypt, systemEncrypt, systemEnvelopeKeyId } from './system';
import { WRAP_PREFIX, assertUserId, unwrapDek, wrapDek, type EncryptionKeyRow } from './userKeys';

export interface MasterKeyRotationResult {
  activeMasterKeyId: string;
  /** Anzahl neu gewrappter DEKs */
  rewrappedKeys: number;
  /** DEKs, die bereits unter dem aktiven Key lagen */
  alreadyCurrent: number;
  /** neu verschlüsselte System-Envelopes (E-Mail, LDAP-Bind-Passwort) */
  systemReencrypted: number;
  /** neu berechnete email_hash-Werte */
  emailHashesUpdated: number;
}

function wrappedKeyId(wrapped: string): string | null {
  const parts = wrapped.split('.');
  return parts.length === 4 && parts[0] === WRAP_PREFIX ? parts[1]! : null;
}

/** Wrappt alle DEKs mit dem aktiven Master Key neu und verschlüsselt System-Envelopes neu. */
export async function rotateMasterKey(
  opts: {
    /** Nur diese Benutzer (DEKs + E-Mail) bearbeiten, LDAP-Einstellungen auslassen – für Tests. */
    onlyUserIds?: number[];
  } = {},
): Promise<MasterKeyRotationResult> {
  const scoped = opts.onlyUserIds !== undefined;
  const ids = opts.onlyUserIds ?? [];
  const ring = getMasterKeyRing();
  const result: MasterKeyRotationResult = {
    activeMasterKeyId: ring.activeId,
    rewrappedKeys: 0,
    alreadyCurrent: 0,
    systemReencrypted: 0,
    emailHashesUpdated: 0,
  };
  await db.transaction(async (trx) => {
    // --- Benutzer-DEKs ---
    const keyQuery = trx(tbl('encryption_keys')).select('id', 'user_id', 'key_version', 'wrapped_dek', 'master_key_id');
    if (scoped) keyQuery.whereIn('user_id', ids);
    const rows = (await keyQuery.forUpdate()) as EncryptionKeyRow[];
    for (const row of rows) {
      if (wrappedKeyId(row.wrapped_dek) === ring.activeId && row.master_key_id === ring.activeId) {
        result.alreadyCurrent++;
        continue;
      }
      const userId = Number(row.user_id);
      const version = Number(row.key_version);
      const { dek } = unwrapDek(row.wrapped_dek, userId, version);
      const { wrapped, masterKeyId } = wrapDek(dek, userId, version);
      dek.fill(0);
      await trx(tbl('encryption_keys')).where({ id: row.id }).update({ wrapped_dek: wrapped, master_key_id: masterKeyId });
      result.rewrappedKeys++;
    }

    // --- System-Envelopes: users.email_enc (+ email_hash) ---
    if ((await trx.schema.hasTable(tbl('users'))) && (await trx.schema.hasColumn(tbl('users'), 'email_enc'))) {
      const hasHash = await trx.schema.hasColumn(tbl('users'), 'email_hash');
      const userQuery = trx(tbl('users'))
        .select(hasHash ? ['id', 'email_enc', 'email_hash'] : ['id', 'email_enc'])
        .whereNotNull('email_enc');
      if (scoped) userQuery.whereIn('id', ids);
      const users = (await userQuery.forUpdate()) as Array<{ id: number; email_enc: string; email_hash?: string | null }>;
      for (const u of users) {
        if (!u.email_enc) continue;
        const update: Record<string, string> = {};
        const email = systemDecrypt(u.email_enc, 'users:email');
        if (systemEnvelopeKeyId(u.email_enc) !== ring.activeId) {
          update.email_enc = systemEncrypt(email, 'users:email');
          result.systemReencrypted++;
        }
        if (hasHash && u.email_hash) {
          const h = systemBlindIndex(email.toLowerCase(), 'email');
          if (h !== u.email_hash) {
            update.email_hash = h;
            result.emailHashesUpdated++;
          }
        }
        if (Object.keys(update).length) await trx(tbl('users')).where({ id: u.id }).update(update);
      }
    }

    // --- System-Envelopes: ldap_settings.bind_password_enc ---
    if (
      !scoped &&
      (await trx.schema.hasTable(tbl('ldap_settings'))) &&
      (await trx.schema.hasColumn(tbl('ldap_settings'), 'bind_password_enc'))
    ) {
      const settings = (await trx(tbl('ldap_settings'))
        .select('kind', 'bind_password_enc')
        .whereNotNull('bind_password_enc')
        .forUpdate()) as Array<{ kind: string; bind_password_enc: string }>;
      for (const s of settings) {
        if (!s.bind_password_enc || systemEnvelopeKeyId(s.bind_password_enc) === ring.activeId) continue;
        const aad = `ldap_settings:${s.kind}`;
        const pw = systemDecrypt(s.bind_password_enc, aad);
        await trx(tbl('ldap_settings')).where({ kind: s.kind }).update({ bind_password_enc: systemEncrypt(pw, aad) });
        result.systemReencrypted++;
      }
    }
  });
  clearKeyCache();
  return result;
}

// ---------------------------------------------------------------------------
// DEK-Rotation pro Benutzer
// ---------------------------------------------------------------------------

export interface ReencryptContext {
  oldVersion: number;
  newVersion: number;
}

/**
 * Hook-Schnittstelle `reencryptAllForUser`: wird von einem Service (Backend-Agent) registriert.
 * Läuft innerhalb der Rotations-Transaktion, NACHDEM die neue Version aktiv ist. Er muss alle
 * Datensätze des Benutzers (user_settings, work_entries, work_intervals, absences) mit
 * `decryptForUser(…, trx)` lesen und mit `encryptForUser(…, trx)` neu schreiben und dabei
 * `day_key = blindIndex(userId, date, 'day', trx)` NEU berechnen (der Indexschlüssel hängt am DEK).
 * Wirft der Hook, wird die gesamte Rotation zurückgerollt.
 */
export type ReencryptAllForUser = (trx: Knex.Transaction, userId: number, ctx: ReencryptContext) => Promise<void>;

let reencryptHook: ReencryptAllForUser | null = null;

export function registerReencryptHook(fn: ReencryptAllForUser | null): void {
  reencryptHook = fn;
}

/**
 * Erzeugt einen neuen DEK (key_version = max + 1), setzt den bisherigen aktiven auf `retired`
 * und ruft den registrierten Re-Encryption-Hook auf. Ohne Hook nur mit `skipReencrypt: true`
 * (dann bleiben Altdaten unter der alten Version lesbar, aber day_key-Werte passen nicht mehr
 * zum neuen Indexschlüssel ⇒ nur für Tests/Spezialfälle).
 */
export async function rotateUserDek(
  userId: number,
  opts: { skipReencrypt?: boolean } = {},
): Promise<ReencryptContext> {
  assertUserId(userId);
  if (!reencryptHook && !opts.skipReencrypt) {
    throw new Error('Kein Re-Encryption-Hook registriert (registerReencryptHook). DEK-Rotation abgebrochen.');
  }
  invalidateUser(userId);
  try {
    return await db.transaction(async (trx) => {
      const rows = (await trx(tbl('encryption_keys'))
        .where({ user_id: userId })
        .select('id', 'key_version', 'status')
        .forUpdate()) as Array<Pick<EncryptionKeyRow, 'id' | 'key_version' | 'status'>>;
      const current = rows.filter((r) => r.status === 'active').sort((a, b) => b.key_version - a.key_version)[0];
      if (!current) throw new Error(`Kein aktiver Schlüssel für Benutzer ${userId} vorhanden.`);
      const oldVersion = Number(current.key_version);
      const newVersion = Math.max(...rows.map((r) => Number(r.key_version))) + 1;
      const dek = randomKey();
      const { wrapped, masterKeyId } = wrapDek(dek, userId, newVersion);
      dek.fill(0);
      await trx(tbl('encryption_keys'))
        .where({ user_id: userId, status: 'active' })
        .update({ status: 'retired', rotated_at: new Date() });
      await trx(tbl('encryption_keys')).insert({
        user_id: userId,
        key_version: newVersion,
        wrapped_dek: wrapped,
        master_key_id: masterKeyId,
        status: 'active',
        created_at: new Date(),
        rotated_at: null,
      });
      invalidateUser(userId);
      const ctx = { oldVersion, newVersion };
      if (reencryptHook && !opts.skipReencrypt) await reencryptHook(trx, userId, ctx);
      return ctx;
    });
  } finally {
    invalidateUser(userId);
  }
}
