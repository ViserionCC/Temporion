/** Zentraler pino-Logger mit Redaction sensibler Felder (Liste aus security/logRedact). */
import pino from 'pino';
import { redactPaths as securityRedactPaths } from './security/logRedact';
import { getConfig } from './config';

const BASE_REDACT = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordConfirm',
  '*.currentPassword',
  '*.newPassword',
  '*.newPasswordConfirm',
  '*.bindPassword',
  '*.token',
];

export const redactPaths: string[] = [...new Set([...BASE_REDACT, ...securityRedactPaths])];

const config = getConfig();

export const logger = pino({
  level: config.LOG_LEVEL,
  redact: { paths: redactPaths, censor: '[REDACTED]' },
  base: { app: 'azb' },
});

/** Sichere Kurzbeschreibung eines Fehlers für Logs (keine SQL-Werte, keine Bodies). */
export function describeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { error: String(err).slice(0, 200) };
  const e = err as Error & { code?: string; errno?: number; sql?: string; sqlMessage?: string };
  if (e.code?.startsWith('ER_') || e.sql || e.sqlMessage) {
    // Datenbankfehler: nur Code/Nummer – Meldung und SQL können Werte enthalten
    return { name: e.name, code: e.code, errno: e.errno };
  }
  return { name: e.name, code: e.code, message: e.message, stack: e.stack };
}
