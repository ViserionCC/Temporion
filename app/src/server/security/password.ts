/**
 * Passwort-Hashing mit Argon2id (@node-rs/argon2) und Passwort-Richtlinie.
 * Parameter nach OWASP Password Storage Cheat Sheet: m = 19 MiB, t = 2, p = 1.
 */
import { hash, verify, type Algorithm, type Options } from '@node-rs/argon2';

/** Algorithm.Argon2id = 2 (const enum kann mit isolatedModules nicht importiert werden). */
const ARGON2ID = 2 as Algorithm;

export const ARGON2_OPTIONS: Readonly<Options & { memoryCost: number; timeCost: number }> = {
  algorithm: ARGON2ID,
  memoryCost: 19456, // KiB
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;
/** Obergrenze beim Prüfen (DoS-Schutz) – großzügiger als die Richtlinie, falls sich diese ändert. */
const VERIFY_MAX_LENGTH = 1024;

export async function hashPassword(pw: string): Promise<string> {
  if (typeof pw !== 'string' || pw.length === 0) throw new Error('Passwort fehlt.');
  if (pw.length > VERIFY_MAX_LENGTH) throw new Error('Passwort zu lang.');
  return hash(pw, ARGON2_OPTIONS);
}

/** Prüft ein Passwort. Ungültige/fehlende Hashes ⇒ false (keine Exception). */
export async function verifyPassword(hashed: string, pw: string): Promise<boolean> {
  if (typeof hashed !== 'string' || !hashed.startsWith('$argon2')) return false;
  if (typeof pw !== 'string' || pw.length === 0 || pw.length > VERIFY_MAX_LENGTH) return false;
  try {
    return await verify(hashed, pw);
  } catch {
    return false;
  }
}

/** true, wenn der Hash mit schwächeren als den aktuellen Parametern erzeugt wurde (Rehash nach Login). */
export function needsRehash(hashed: string): boolean {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(hashed);
  if (!m) return true;
  return Number(m[1]) < ARGON2_OPTIONS.memoryCost || Number(m[2]) < ARGON2_OPTIONS.timeCost;
}

/** Kleine Liste trivialer Passwörter (Vergleich ohne Groß-/Kleinschreibung). */
const TRIVIAL = new Set([
  '1234567890', '12345678901', '123456789012', '0123456789', '0987654321', '1111111111', '0000000000',
  'qwertzuiop', 'qwertyuiop', 'asdfghjkl', 'asdfghjklö', 'yxcvbnm', 'password', 'password1', 'password12',
  'password123', 'passwort', 'passwort1', 'passwort12', 'passwort123', 'passwort1234', 'passwort12345',
  'password1234', 'password12345', 'iloveyou12', 'letmein123', 'welcome123', 'willkommen', 'willkommen1',
  'willkommen123', 'hallo12345', 'hallohallo', 'geheim1234', 'geheimgeheim', 'sommer2024', 'sommer2025',
  'sommer2026', 'winter2024', 'winter2025', 'winter2026', 'admin12345', 'administrator', 'adminadmin',
  'changeme123', 'qwertz1234', 'qwerty1234', 'abcdefghij', 'abc1234567', 'zeiterfassung', 'arbeitszeit',
  'arbeitszeiten', 'passwortpasswort', 'passwordpassword', '1q2w3e4r5t', '1qay2wsx3edc', 'qayxswedc',
]);

/** Liefert eine Liste deutscher Fehlermeldungen (leer = Passwort erfüllt die Richtlinie). */
export function validatePasswordPolicy(pw: string, ctx: { username?: string; email?: string } = {}): string[] {
  const errors: string[] = [];
  if (typeof pw !== 'string' || pw.length === 0) return ['Bitte geben Sie ein Passwort ein.'];
  const len = [...pw].length;
  if (len < PASSWORD_MIN_LENGTH) errors.push(`Das Passwort muss mindestens ${PASSWORD_MIN_LENGTH} Zeichen lang sein.`);
  if (len > PASSWORD_MAX_LENGTH) errors.push(`Das Passwort darf höchstens ${PASSWORD_MAX_LENGTH} Zeichen lang sein.`);
  const lower = pw.trim().toLowerCase();
  const username = ctx.username?.trim().toLowerCase();
  const email = ctx.email?.trim().toLowerCase();
  if (username && lower === username) errors.push('Das Passwort darf nicht dem Benutzernamen entsprechen.');
  if (email && (lower === email || lower === email.split('@')[0])) {
    errors.push('Das Passwort darf nicht der E-Mail-Adresse entsprechen.');
  }
  if (TRIVIAL.has(lower) || /^(.)\1+$/.test(pw)) {
    errors.push('Das Passwort ist zu leicht zu erraten. Bitte wählen Sie ein anderes.');
  }
  return errors;
}
