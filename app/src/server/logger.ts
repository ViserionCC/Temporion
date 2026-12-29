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

type DbLike = Error & { code?: string; errno?: number; sql?: string; sqlMessage?: string; query?: string; params?: unknown; cause?: unknown };

/** Sucht in der Cause-Kette (Drizzle umhüllt Treiberfehler) nach dem MySQL-Fehlercode. */
function dbCause(err: DbLike): DbLike | null {
  let e: unknown = err;
  for (let i = 0; i < 5 && e instanceof Error; i++) {
    const x = e as DbLike;
    if (x.code?.startsWith('ER_') || x.sql || x.sqlMessage) return x;
    e = x.cause;
  }
  return null;
}

/** Sichere Kurzbeschreibung eines Fehlers für Logs (keine SQL-Werte, keine Bodies). */
export function describeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { error: String(err).slice(0, 200) };
  const e = err as DbLike;
  const cause = dbCause(e);
  if (cause || e.query !== undefined || e.params !== undefined || e.name === 'DrizzleQueryError') {
    // Datenbankfehler: nur Code/Nummer – Meldung und SQL (Drizzle: "Failed query … params") können Werte enthalten
    return { name: 'DatabaseError', code: cause?.code, errno: cause?.errno };
  }
  return { name: e.name, code: e.code, message: e.message, stack: e.stack };
}
