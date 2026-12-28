/**
 * /api/keys – Schlüsselsicherung des eigenen Kontos (Download / Wiederherstellung).
 * Nur eigene Schlüssel (req.user.id); lokale Konten müssen zusätzlich ihr Passwort bestätigen.
 */
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { db, users } from '../db';
import type { AppEnv } from '../http/ctx';
import { ctxOf, readJson, userOf } from '../http/helpers';
import { verifyPassword } from '../security/password';
import { createLimiter } from '../security';
import { audit } from '../services/audit';
import { Errors } from '../errors';
import { PASSPHRASE_MIN, createKeyBackup, restoreKeyBackup } from '../services/keyBackup';
import { passwordField } from '../validation';

export const keysRouter = new Hono<AppEnv>();

const limiter = createLimiter({ windowMs: 15 * 60 * 1000, limit: 10, keyGenerator: (c) => `keys:${c.get('ctx').user?.id ?? 0}` });
keysRouter.use(limiter);

const passphrase = z.string().min(PASSPHRASE_MIN, `Die Passphrase braucht mindestens ${PASSPHRASE_MIN} Zeichen.`).max(256);

async function requirePasswordIfLocal(userId: number, password: string | undefined): Promise<void> {
  const [row] = await db
    .select({ authSource: users.authSource, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) throw Errors.unauthorized();
  if (row.authSource !== 'local') return; // Verzeichniskonten haben kein lokales Passwort
  const ok = row.passwordHash && password ? await verifyPassword(row.passwordHash, password) : false;
  if (!ok) throw Errors.validation('Das Passwort ist falsch.', { fields: { password: 'Das Passwort ist falsch.' } });
}

const backupSchema = z
  .object({ passphrase, passphraseConfirm: z.string().max(256), password: passwordField.optional() })
  .strict()
  .refine((v) => v.passphrase === v.passphraseConfirm, { path: ['passphraseConfirm'], message: 'Die Passphrasen stimmen nicht überein.' });

keysRouter.post('/backup', async (c) => {
  const input = backupSchema.parse(await readJson(c));
  const user = userOf(c);
  await requirePasswordIfLocal(user.id, input.password);
  const file = await createKeyBackup(user.id, input.passphrase);
  await audit(ctxOf(c), 'keys.backup_created', { type: 'user', id: user.id });
  c.header('Cache-Control', 'no-store');
  c.header('Content-Disposition', `attachment; filename="azb-schluessel-${user.id}.azbkey"`);
  return c.body(JSON.stringify(file, null, 2), 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

const restoreSchema = z
  .object({ passphrase: z.string().min(1).max(256), password: passwordField.optional(), file: z.unknown() })
  .strict();

keysRouter.post('/restore', async (c) => {
  const input = restoreSchema.parse(await readJson(c));
  const user = userOf(c);
  await requirePasswordIfLocal(user.id, input.password);
  const result = await restoreKeyBackup(user.id, input.file, input.passphrase);
  await audit(ctxOf(c), 'keys.backup_restored', { type: 'user', id: user.id }, { restored: result.restored });
  return c.json(result);
});
