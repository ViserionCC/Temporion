/**
 * Schlüsselsicherung ("Wiederherstellungsdatei"): die DEKs eines Benutzers, verschlüsselt mit einer
 * selbst gewählten Passphrase. Ausschließlich symmetrische Verfahren (scrypt + AES-256-GCM, kein RSA/ECC),
 * die nach heutigem Stand auch gegen Quantencomputer als sicher gelten (Grover halbiert die Schlüsselstärke
 * von AES-256 auf ~128 Bit). Die Stärke hängt dann an der Passphrase.
 */
import { randomBytes, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { aesGcmDecrypt, aesGcmEncrypt, b64urlDecodeStrict } from '../crypto/primitives';
import { DecryptionError, exportUserDeks, importUserDeks, KeyConflictError } from '../crypto';
import { Errors } from '../errors';

const scrypt = promisify(scryptCb) as (pw: Buffer, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

export const BACKUP_FORMAT = 'azb-key-backup';
const KDF = { N: 131072, r: 8, p: 1 } as const; // 128 MiB
const MAX_N = 1 << 18;

export const PASSPHRASE_MIN = 12;

const aad = (userId: number) => `azb-key-backup:1:${userId}`;

async function deriveKey(passphrase: string, salt: Buffer, N: number, r: number, p: number): Promise<Buffer> {
  return scrypt(Buffer.from(passphrase.normalize('NFKC'), 'utf8'), salt, 32, { N, r, p, maxmem: 512 * 1024 * 1024 });
}

export interface KeyBackupFile {
  format: typeof BACKUP_FORMAT;
  version: 1;
  userId: number;
  createdAt: string;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  cipher: 'AES-256-GCM';
  iv: string;
  ct: string;
}

export async function createKeyBackup(userId: number, passphrase: string): Promise<KeyBackupFile> {
  const deks = await exportUserDeks(userId);
  if (deks.length === 0) throw Errors.notFound('Für Ihr Konto ist kein Schlüssel vorhanden.');
  const plain = Buffer.from(
    JSON.stringify({ activeVersion: deks.find((d) => d.active)?.version ?? Math.max(...deks.map((d) => d.version)), keys: deks.map((d) => ({ version: d.version, dek: d.dek.toString('base64url') })) }),
    'utf8',
  );
  deks.forEach((d) => d.dek.fill(0));
  const salt = randomBytes(16);
  const key = await deriveKey(passphrase, salt, KDF.N, KDF.r, KDF.p);
  const { iv, ct } = aesGcmEncrypt(key, plain, aad(userId));
  key.fill(0);
  plain.fill(0);
  return {
    format: BACKUP_FORMAT,
    version: 1,
    userId,
    createdAt: new Date().toISOString(),
    kdf: { name: 'scrypt', ...KDF, salt: salt.toString('base64url') },
    cipher: 'AES-256-GCM',
    iv: iv.toString('base64url'),
    ct: ct.toString('base64url'),
  };
}

const fileSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(1),
  userId: z.number().int().positive(),
  createdAt: z.string().max(64),
  kdf: z.object({
    name: z.literal('scrypt'),
    N: z.number().int().min(1 << 14).max(MAX_N),
    r: z.number().int().min(8).max(8),
    p: z.number().int().min(1).max(1),
    salt: z.string().min(8).max(64),
  }),
  cipher: z.literal('AES-256-GCM'),
  iv: z.string().max(64),
  ct: z.string().max(8192),
});

const plainSchema = z.object({
  activeVersion: z.number().int().positive(),
  keys: z.array(z.object({ version: z.number().int().positive(), dek: z.string().length(43) })).min(1).max(1000),
});

export async function restoreKeyBackup(userId: number, fileInput: unknown, passphrase: string): Promise<{ restored: number; unchanged: number }> {
  const parsed = fileSchema.safeParse(fileInput);
  if (!parsed.success) throw Errors.validation('Das ist keine gültige Schlüsselsicherung.');
  const f = parsed.data;
  if (f.userId !== userId) throw Errors.forbidden('Diese Schlüsselsicherung gehört zu einem anderen Konto.');
  let plain: Buffer;
  try {
    const key = await deriveKey(passphrase, b64urlDecodeStrict(f.kdf.salt), f.kdf.N, f.kdf.r, f.kdf.p);
    plain = aesGcmDecrypt(key, b64urlDecodeStrict(f.iv), b64urlDecodeStrict(f.ct), aad(userId));
    key.fill(0);
  } catch (e) {
    if (e instanceof DecryptionError) throw Errors.validation('Passphrase falsch oder Datei beschädigt.');
    throw Errors.validation('Die Schlüsselsicherung ist beschädigt.');
  }
  let content;
  try {
    content = plainSchema.parse(JSON.parse(plain.toString('utf8')));
  } catch {
    throw Errors.validation('Die Schlüsselsicherung ist beschädigt.');
  } finally {
    plain.fill(0);
  }
  const keys = content.keys.map((k) => ({ version: k.version, dek: b64urlDecodeStrict(k.dek) }));
  if (keys.some((k) => k.dek.length !== 32)) throw Errors.validation('Die Schlüsselsicherung ist beschädigt.');
  try {
    return await importUserDeks(userId, keys, content.activeVersion);
  } catch (e) {
    if (e instanceof KeyConflictError) {
      throw Errors.conflict('Ihr aktueller Schlüssel unterscheidet sich von der Sicherung. Es wurde nichts überschrieben.');
    }
    throw e;
  } finally {
    keys.forEach((k) => k.dek.fill(0));
  }
}
