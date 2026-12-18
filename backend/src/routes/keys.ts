/**
 * /api/keys – Schlüsselsicherung des eigenen Kontos (Download / Wiederherstellung).
 * Nur eigene Schlüssel (req.user.id); lokale Konten müssen zusätzlich ihr Passwort bestätigen.
 */
import { Router } from 'express';
import { z } from 'zod';
import { db, tbl } from '../db/knex';
import { verifyPassword } from '../security/password';
import { createLimiter } from '../security';
import { audit } from '../services/audit';
import { Errors } from '../errors';
import { PASSPHRASE_MIN, createKeyBackup, restoreKeyBackup } from '../services/keyBackup';
import { passwordField } from '../validation';

export const keysRouter = Router();

const limiter = createLimiter({ windowMs: 15 * 60 * 1000, limit: 10, keyGenerator: (req) => `keys:${req.user?.id ?? 0}` });
keysRouter.use(limiter);

const passphrase = z.string().min(PASSPHRASE_MIN, `Die Passphrase braucht mindestens ${PASSPHRASE_MIN} Zeichen.`).max(256);

async function requirePasswordIfLocal(userId: number, password: string | undefined): Promise<void> {
  const row = (await db(tbl('users')).where({ id: userId }).first('auth_source', 'password_hash')) as
    | { auth_source: string; password_hash: string | null }
    | undefined;
  if (!row) throw Errors.unauthorized();
  if (row.auth_source !== 'local') return; // Verzeichniskonten haben kein lokales Passwort
  const ok = row.password_hash && password ? await verifyPassword(row.password_hash, password) : false;
  if (!ok) throw Errors.validation('Das Passwort ist falsch.', { fields: { password: 'Das Passwort ist falsch.' } });
}

const backupSchema = z
  .object({ passphrase, passphraseConfirm: z.string().max(256), password: passwordField.optional() })
  .strict()
  .refine((v) => v.passphrase === v.passphraseConfirm, { path: ['passphraseConfirm'], message: 'Die Passphrasen stimmen nicht überein.' });

keysRouter.post('/backup', async (req, res) => {
  const input = backupSchema.parse(req.body);
  await requirePasswordIfLocal(req.user!.id, input.password);
  const file = await createKeyBackup(req.user!.id, input.passphrase);
  await audit(req, 'keys.backup_created', { type: 'user', id: req.user!.id });
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition', `attachment; filename="azb-schluessel-${req.user!.id}.azbkey"`);
  res.type('application/json').send(JSON.stringify(file, null, 2));
});

const restoreSchema = z
  .object({ passphrase: z.string().min(1).max(256), password: passwordField.optional(), file: z.unknown() })
  .strict();

keysRouter.post('/restore', async (req, res) => {
  const input = restoreSchema.parse(req.body);
  await requirePasswordIfLocal(req.user!.id, input.password);
  const result = await restoreKeyBackup(req.user!.id, input.file, input.passphrase);
  await audit(req, 'keys.backup_restored', { type: 'user', id: req.user!.id }, { restored: result.restored });
  res.json(result);
});
