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
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { db, encryptionKeys, ldapSettings, orgTemplates, users, type Tx } from '../db';
import { clearKeyCache, invalidateUser } from './keyCache';
import { getMasterKeyRing } from './masterKeys';
import { randomKey } from './primitives';
import { systemBlindIndex, systemDecrypt, systemEncrypt, systemEnvelopeKeyId } from './system';
import { WRAP_PREFIX, assertUserId, unwrapDek, wrapDek } from './userKeys';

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
    const rows = await trx
      .select()
      .from(encryptionKeys)
      .where(scoped ? inArray(encryptionKeys.userId, ids) : undefined)
      .for('update');
    for (const row of rows) {
      if (wrappedKeyId(row.wrappedDek) === ring.activeId && row.masterKeyId === ring.activeId) {
        result.alreadyCurrent++;
        continue;
      }
      const userId = Number(row.userId);
      const version = Number(row.keyVersion);
      const { dek } = unwrapDek(row.wrappedDek, userId, version);
      const { wrapped, masterKeyId } = wrapDek(dek, userId, version);
      dek.fill(0);
      await trx.update(encryptionKeys).set({ wrappedDek: wrapped, masterKeyId }).where(eq(encryptionKeys.id, row.id));
      result.rewrappedKeys++;
    }

    // --- System-Envelopes: users.email_enc (+ email_hash) ---
    const withEmail = await trx
      .select({ id: users.id, emailEnc: users.emailEnc, emailHash: users.emailHash })
      .from(users)
      .where(scoped ? and(isNotNull(users.emailEnc), inArray(users.id, ids)) : isNotNull(users.emailEnc))
      .for('update');
    for (const u of withEmail) {
      if (!u.emailEnc) continue;
      const update: { emailEnc?: string; emailHash?: string } = {};
      const email = systemDecrypt(u.emailEnc, 'users:email');
      if (systemEnvelopeKeyId(u.emailEnc) !== ring.activeId) {
        update.emailEnc = systemEncrypt(email, 'users:email');
        result.systemReencrypted++;
      }
      if (u.emailHash) {
        const h = systemBlindIndex(email.toLowerCase(), 'email');
        if (h !== u.emailHash) {
          update.emailHash = h;
          result.emailHashesUpdated++;
        }
      }
      if (Object.keys(update).length) await trx.update(users).set(update).where(eq(users.id, u.id));
    }

    if (!scoped) {
      // --- System-Envelopes: ldap_settings.bind_password_enc ---
      const settings = await trx
        .select({ kind: ldapSettings.kind, bindPasswordEnc: ldapSettings.bindPasswordEnc })
        .from(ldapSettings)
        .where(isNotNull(ldapSettings.bindPasswordEnc))
        .for('update');
      for (const s of settings) {
        if (!s.bindPasswordEnc || systemEnvelopeKeyId(s.bindPasswordEnc) === ring.activeId) continue;
        const aad = `ldap_settings:${s.kind}`;
        const pw = systemDecrypt(s.bindPasswordEnc, aad);
        await trx.update(ldapSettings).set({ bindPasswordEnc: systemEncrypt(pw, aad) }).where(eq(ldapSettings.kind, s.kind));
        result.systemReencrypted++;
      }

      // --- System-Envelopes: org_templates (Vorlagen der Organisation) ---
      const templates = await trx.select().from(orgTemplates).for('update');
      for (const t of templates) {
        const update: { payloadEnc?: string; fileEnc?: string } = {};
        if (systemEnvelopeKeyId(t.payloadEnc) !== ring.activeId) {
          update.payloadEnc = systemEncrypt(systemDecrypt(t.payloadEnc, `org_templates:${t.id}:payload`), `org_templates:${t.id}:payload`);
          result.systemReencrypted++;
        }
        if (systemEnvelopeKeyId(t.fileEnc) !== ring.activeId) {
          update.fileEnc = systemEncrypt(systemDecrypt(t.fileEnc, `org_templates:${t.id}:file`), `org_templates:${t.id}:file`);
          result.systemReencrypted++;
        }
        if (Object.keys(update).length) await trx.update(orgTemplates).set(update).where(eq(orgTemplates.id, t.id));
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
export type ReencryptAllForUser = (trx: Tx, userId: number, ctx: ReencryptContext) => Promise<void>;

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
      const rows = await trx
        .select({ id: encryptionKeys.id, keyVersion: encryptionKeys.keyVersion, status: encryptionKeys.status })
        .from(encryptionKeys)
        .where(eq(encryptionKeys.userId, userId))
        .for('update');
      const current = rows.filter((r) => r.status === 'active').sort((a, b) => b.keyVersion - a.keyVersion)[0];
      if (!current) throw new Error(`Kein aktiver Schlüssel für Benutzer ${userId} vorhanden.`);
      const oldVersion = Number(current.keyVersion);
      const newVersion = Math.max(...rows.map((r) => Number(r.keyVersion))) + 1;
      const dek = randomKey();
      const { wrapped, masterKeyId } = wrapDek(dek, userId, newVersion);
      dek.fill(0);
      await trx
        .update(encryptionKeys)
        .set({ status: 'retired', rotatedAt: new Date() })
        .where(and(eq(encryptionKeys.userId, userId), eq(encryptionKeys.status, 'active')));
      await trx.insert(encryptionKeys).values({
        userId,
        keyVersion: newVersion,
        wrappedDek: wrapped,
        masterKeyId,
        status: 'active',
        createdAt: new Date(),
        rotatedAt: null,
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
