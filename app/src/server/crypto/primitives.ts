/**
 * Kryptografische Grundbausteine (nur Node-Built-in `crypto`).
 *
 *  - AES-256-GCM mit 12-Byte-IV (zufällig pro Verschlüsselung) und 16-Byte-Tag
 *  - HKDF-SHA256 für Schlüsselableitungen
 *  - HMAC-SHA256 für Blind-Indizes
 *  - Envelope-Strings `<prefix>.<keyRef>.<iv b64url>.<ct||tag b64url>`
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { DecryptionError } from './errors';

export const KEY_BYTES = 32;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;

/** HKDF-info-Strings laut Vertrag (Abschnitt 4). */
export const HKDF_INFO = {
  userEnc: 'azb-enc',
  userIdx: 'azb-idx',
  systemEnc: 'azb-system-enc',
  systemIdx: 'azb-system-idx',
} as const;

/** HKDF-SHA256 → 32 Byte. Salt leer (Eingangsschlüssel ist bereits gleichverteilt zufällig). */
export function hkdf(ikm: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.alloc(0), Buffer.from(info, 'utf8'), KEY_BYTES));
}

export function aesGcmEncrypt(key: Buffer, plaintext: Buffer, aad: string): { iv: Buffer; ct: Buffer } {
  if (key.length !== KEY_BYTES) throw new Error('Ungültige Schlüssellänge.');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return { iv, ct };
}

/** Entschlüsselt ct||tag. Jeder Fehler (Tag, Länge, …) ⇒ DecryptionError ohne Details. */
export function aesGcmDecrypt(key: Buffer, iv: Buffer, ctWithTag: Buffer, aad: string): Buffer {
  try {
    if (key.length !== KEY_BYTES || iv.length !== IV_BYTES || ctWithTag.length < TAG_BYTES) throw new Error();
    const tag = ctWithTag.subarray(ctWithTag.length - TAG_BYTES);
    const ct = ctWithTag.subarray(0, ctWithTag.length - TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    throw new DecryptionError();
  }
}

/** HMAC-SHA256 als Hex. Zweck und Wert werden mit NUL getrennt (keine Mehrdeutigkeit). */
export function hmacHex(key: Buffer, purpose: string, value: string): string {
  return createHmac('sha256', key).update(purpose, 'utf8').update('\u0000').update(value, 'utf8').digest('hex');
}

const B64URL = /^[A-Za-z0-9_-]+$/;

/** Strikte base64url-Dekodierung (kanonisch, ohne Padding) – sonst DecryptionError. */
export function b64urlDecodeStrict(s: string): Buffer {
  if (!B64URL.test(s)) throw new DecryptionError();
  const buf = Buffer.from(s, 'base64url');
  if (buf.toString('base64url') !== s) throw new DecryptionError();
  return buf;
}

export interface ParsedEnvelope {
  prefix: string;
  keyRef: string;
  iv: Buffer;
  ct: Buffer;
}

export function formatEnvelope(prefix: string, keyRef: string | number, iv: Buffer, ct: Buffer): string {
  return `${prefix}.${keyRef}.${iv.toString('base64url')}.${ct.toString('base64url')}`;
}

/** Zerlegt einen Envelope; prüft Präfix, Schlüsselreferenz und Längen. */
export function parseEnvelope(envelope: unknown, expectedPrefix: string, keyRefPattern: RegExp): ParsedEnvelope {
  if (typeof envelope !== 'string') throw new DecryptionError();
  const parts = envelope.split('.');
  if (parts.length !== 4) throw new DecryptionError();
  const [prefix, keyRef, ivS, ctS] = parts as [string, string, string, string];
  if (prefix !== expectedPrefix || !keyRefPattern.test(keyRef)) throw new DecryptionError();
  const iv = b64urlDecodeStrict(ivS);
  const ct = b64urlDecodeStrict(ctS);
  if (iv.length !== IV_BYTES || ct.length < TAG_BYTES) throw new DecryptionError();
  return { prefix, keyRef, iv, ct };
}

export function randomKey(): Buffer {
  return randomBytes(KEY_BYTES);
}
