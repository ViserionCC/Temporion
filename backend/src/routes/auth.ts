/** /api/auth – CSRF-Token, Status, Registrierung, Login/Logout, Passwort. */
import { Router } from 'express';
import { z } from 'zod';
import type { AuthStatus } from '@azb/shared';
import { issueCsrfToken } from '../security/csrf';
import { loginLimiter, registerLimiter } from '../security/rateLimit';
import { isDirectoryLoginEnabled } from '../ldap/index';
import { changePassword, login, register } from '../auth/service';
import { SESSION_COOKIE, clearSessionCookie, createSession, destroySession, destroyUserSessions, hashToken } from '../auth/sessions';
import { requireAuth } from '../middleware/auth';
import { getAppSettingsRow } from '../services/system';
import { toPublicUser } from '../services/users';
import { audit } from '../services/audit';
import { emailSchema, passwordField, usernameSchema } from '../validation';
import { describeError, logger } from '../logger';

export const authRouter = Router();

const registerSchema = z
  .object({
    username: usernameSchema,
    email: emailSchema,
    password: passwordField,
    passwordConfirm: z.string().max(1024),
  })
  .strict();

const loginSchema = z
  .object({
    username: z.string().trim().min(1, 'Benutzername fehlt.').max(256, 'Benutzername ist zu lang.'),
    password: passwordField,
    method: z.enum(['local', 'ldap', 'ad', 'auto']).optional().default('auto'),
  })
  .strict();

const passwordSchema = z
  .object({
    currentPassword: passwordField,
    newPassword: passwordField,
    newPasswordConfirm: z.string().max(1024),
  })
  .strict();

authRouter.get('/csrf', (req, res) => {
  const csrfToken = issueCsrfToken(req, res);
  res.json({ csrfToken });
});

async function directoryEnabled(kind: 'ldap' | 'ad'): Promise<boolean> {
  try {
    return await isDirectoryLoginEnabled(kind);
  } catch (err) {
    logger.warn({ err: describeError(err), kind }, 'LDAP-Status konnte nicht ermittelt werden');
    return false;
  }
}

authRouter.get('/status', async (_req, res) => {
  const s = await getAppSettingsRow();
  const [ldapEnabled, adEnabled] = await Promise.all([directoryEnabled('ldap'), directoryEnabled('ad')]);
  const body: AuthStatus = {
    setupRequired: !s.admin_initialized,
    registrationEnabled: !s.admin_initialized || s.registration_enabled,
    ldapEnabled,
    adEnabled,
  };
  res.json(body);
});

/** Bestehende Session (falls vorhanden) beenden – Schutz vor Session Fixation */
async function dropCurrentSession(req: import('express').Request): Promise<void> {
  const token = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
  if (token) await destroySession(hashToken(token));
}

authRouter.post('/register', registerLimiter, async (req, res) => {
  const input = registerSchema.parse(req.body);
  const { user } = await register(req, input);
  await dropCurrentSession(req);
  await createSession(req, res, user.id);
  res.status(201).json({ user });
});

authRouter.post('/login', loginLimiter, async (req, res) => {
  const input = loginSchema.parse(req.body);
  const row = await login(req, input.username, input.password, input.method);
  await dropCurrentSession(req);
  await createSession(req, res, row.id);
  res.json({ user: toPublicUser(row) });
});

authRouter.post('/logout', requireAuth, async (req, res) => {
  if (req.sessionId) await destroySession(req.sessionId);
  clearSessionCookie(res);
  await audit(req, 'auth.logout', { type: 'user', id: req.user!.id });
  res.status(204).end();
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

authRouter.put('/password', requireAuth, async (req, res) => {
  const input = passwordSchema.parse(req.body);
  await changePassword(req, req.user!.id, input);
  // Alle anderen Sessions beenden
  await destroyUserSessions(req.user!.id, req.sessionId);
  await audit(req, 'auth.password_changed', { type: 'user', id: req.user!.id });
  res.status(204).end();
});
