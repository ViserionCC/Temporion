/**
 * Logger des LDAP-Moduls (Child des zentralen Loggers mit Redaction). Es werden NIE Passwörter,
 * Bind-Passwörter oder vollständige Fehlerobjekte geloggt – nur Codes und knappe Meldungen.
 */
import { logger } from '../logger';

export const ldapLog = logger.child({ module: 'ldap' });

/** Reduziert einen Fehler auf unkritische Felder (kein Stack, keine Credentials). */
export function errInfo(err: unknown): { name?: string; code?: string | number; message?: string } {
  if (!err || typeof err !== 'object') return { message: String(err).slice(0, 200) };
  const e = err as { name?: string; code?: string | number; message?: string };
  return { name: e.name, code: e.code, message: typeof e.message === 'string' ? e.message.slice(0, 300) : undefined };
}
