/**
 * pino-Redaction: sensible Felder werden in Logs durch "[REDACTED]" ersetzt.
 * Verwendung: pino({ redact: logRedact }) bzw. pinoHttp({ logger, redact: logRedact }).
 * Zusätzlich gilt: Request-Bodies grundsätzlich nicht loggen.
 */
const SENSITIVE_FIELDS = ['password', 'passwordConfirm', 'currentPassword', 'newPassword', 'newPasswordConfirm', 'bindPassword'];

export const redactPaths: string[] = [
  // Header
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  'headers.cookie',
  'headers.authorization',
  'headers["x-csrf-token"]',
  'headers["set-cookie"]',
  // Felder auf oberster Ebene, im Body und eine Ebene tiefer
  ...SENSITIVE_FIELDS.flatMap((f) => [f, `req.body.${f}`, `body.${f}`, `*.${f}`, `*.*.${f}`]),
  'cookie',
  'authorization',
];

export const logRedact = { paths: redactPaths, censor: '[REDACTED]' };

const SENSITIVE_KEYS = new Set(
  [...SENSITIVE_FIELDS, 'cookie', 'authorization', 'x-csrf-token', 'set-cookie', 'csrfToken', 'token'].map((k) =>
    k.toLowerCase(),
  ),
);

/** Entfernt sensible Schlüssel rekursiv (z. B. für Audit-Details). */
export function sanitizeForLog<T>(value: T, depth = 0): T {
  if (depth > 5 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => sanitizeForLog(v, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : sanitizeForLog(v, depth + 1);
  }
  return out as T;
}
