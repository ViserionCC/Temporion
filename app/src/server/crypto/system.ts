/**
 * Systemschlüssel (vom Master Key abgeleitet) für Daten ohne Benutzerbezug bzw. vor Benutzer-DEK:
 * LDAP-Bind-Passwörter, E-Mail-Adressen. Envelope: `s1.<masterKeyId>.<iv>.<ct||tag>`.
 */
import { DecryptionError } from './errors';
import { KEY_ID_PATTERN, getMasterKey, getMasterKeyRing } from './masterKeys';
import { aesGcmDecrypt, aesGcmEncrypt, formatEnvelope, hmacHex, parseEnvelope } from './primitives';

export const SYSTEM_PREFIX = 's1';

export function systemEncrypt(plaintext: string, aad: string): string {
  if (typeof plaintext !== 'string') throw new TypeError('systemEncrypt erwartet einen String.');
  const ring = getMasterKeyRing();
  const { iv, ct } = aesGcmEncrypt(ring.active.systemEncKey, Buffer.from(plaintext, 'utf8'), aad);
  return formatEnvelope(SYSTEM_PREFIX, ring.activeId, iv, ct);
}

export function systemDecrypt(envelope: string, aad: string): string {
  const env = parseEnvelope(envelope, SYSTEM_PREFIX, KEY_ID_PATTERN);
  const mk = getMasterKey(env.keyRef);
  if (!mk) throw new DecryptionError(`Master Key "${env.keyRef}" ist nicht konfiguriert.`);
  return aesGcmDecrypt(mk.systemEncKey, env.iv, env.ct, aad).toString('utf8');
}

/** Liefert die Master-Key-ID eines System-Envelopes (ohne zu entschlüsseln) oder null. */
export function systemEnvelopeKeyId(envelope: string): string | null {
  try {
    return parseEnvelope(envelope, SYSTEM_PREFIX, KEY_ID_PATTERN).keyRef;
  } catch {
    return null;
  }
}

/** Blind-Index mit dem Systemindexschlüssel des AKTIVEN Master Keys (hex, 64 Zeichen). */
export function systemBlindIndex(value: string, purpose: string): string {
  return hmacHex(getMasterKeyRing().active.systemIdxKey, purpose, value);
}

/**
 * Blind-Index unter allen konfigurierten Master Keys (aktiv zuerst). Für Lookups während einer
 * Rotation (`WHERE x_hash IN (...)`), z. B. external_id_hash, der nicht neu berechnet werden kann.
 */
export function systemBlindIndexAll(value: string, purpose: string): string[] {
  const ring = getMasterKeyRing();
  return [ring.active, ...ring.previousIds.map((id) => ring.byId.get(id)!)].map((mk) => hmacHex(mk.systemIdxKey, purpose, value));
}
