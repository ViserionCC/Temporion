/** /api/auth – CSRF-Token, Status, Registrierung, Login/Logout, Passwort. */
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import type { AuthStatus } from '@azb/shared';
import { issueCsrfToken } from '../security/csrf';
import { loginLimiter, registerLimiter } from '../security/rateLimit';
import { isDirectoryLoginEnabled } from '../ldap/index';
import { changePassword, login, register } from '../auth/service';
import { SESSION_COOKIE, clearSessionCookie, createSession, destroySession, destroyUserSessions, hashToken } from '../auth/sessions';
import type { AppContext, AppEnv } from '../http/ctx';
import { ctxOf, readJson, userOf } from '../http/helpers';
import { requireAuth } from '../middleware/auth';
import { getAppSettingsRow } from '../services/system';
import { toPublicUser } from '../services/users';
import { audit } from '../services/audit';
import { emailSchema, passwordField, usernameSchema } from '../validation';
import { describeError, logger } from '../logger';

export const authRouter = new Hono<AppEnv>();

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

authRouter.get('/csrf', (c) => {
  const csrfToken = issueCsrfToken(c);
  return c.json({ csrfToken });
});

async function directoryEnabled(kind: 'ldap' | 'ad'): Promise<boolean> {
  try {
    return await isDirectoryLoginEnabled(kind);
  } catch (err) {
    logger.warn({ err: describeError(err), kind }, 'LDAP-Status konnte nicht ermittelt werden');
    return false;
  }
}

authRouter.get('/status', async (c) => {
  const s = await getAppSettingsRow();
  const [ldapEnabled, adEnabled] = await Promise.all([directoryEnabled('ldap'), directoryEnabled('ad')]);
  const body: AuthStatus = {
    setupRequired: !s.admin_initialized,
    registrationEnabled: !s.admin_initialized || s.registration_enabled,
    ldapEnabled,
    adEnabled,
  };
  return c.json(body);
});

/** Bestehende Session (falls vorhanden) beenden – Schutz vor Session Fixation */
async function dropCurrentSession(c: AppContext): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await destroySession(hashToken(token));
}

authRouter.post('/register', registerLimiter, async (c) => {
  const input = registerSchema.parse(await readJson(c));
  const { user } = await register(ctxOf(c), input);
  await dropCurrentSession(c);
  await createSession(c, user.id);
  return c.json({ user }, 201);
});

authRouter.post('/login', loginLimiter, async (c) => {
  const input = loginSchema.parse(await readJson(c));
  const row = await login(ctxOf(c), input.username, input.password, input.method);
  await dropCurrentSession(c);
  await createSession(c, row.id);
  return c.json({ user: toPublicUser(row) });
});

authRouter.post('/logout', requireAuth, async (c) => {
  const ctx = ctxOf(c);
  if (ctx.sessionId) await destroySession(ctx.sessionId);
  clearSessionCookie(c);
  await audit(ctx, 'auth.logout', { type: 'user', id: userOf(c).id });
  return c.body(null, 204);
});

authRouter.get('/me', requireAuth, (c) => c.json({ user: ctxOf(c).user }));

authRouter.put('/password', requireAuth, async (c) => {
  const input = passwordSchema.parse(await readJson(c));
  const ctx = ctxOf(c);
  const user = userOf(c);
  await changePassword(ctx, user.id, input);
  // Alle anderen Sessions beenden
  await destroyUserSessions(user.id, ctx.sessionId);
  await audit(ctx, 'auth.password_changed', { type: 'user', id: user.id });
  return c.body(null, 204);
});
