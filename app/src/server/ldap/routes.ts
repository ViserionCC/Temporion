/**
 * Admin-Endpunkte für LDAP/AD. Wird vom Backend unter `/api/admin/ldap` hinter
 * `requireAuth` + `requireAdmin` (und CSRF-Schutz) gemountet.
 *
 *   GET  /            → { ldap: LdapConfigView, ad: LdapConfigView }
 *   PUT  /:kind       LdapConfigInput → LdapConfigView   (bindPassword: undefined = unverändert, '' = löschen)
 *   POST /:kind/test  { config?, username?, password? } → LdapTestResult
 *
 * Audit-Einträge (`ldap.update`, `ldap.test`) enthalten nie Passwörter.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { LdapKind } from '@azb/shared';
import { AppError } from '../errors';
import type { AppContext, AppEnv } from '../http/ctx';
import { ctxOf, readJson } from '../http/helpers';
import { audit } from '../services/audit';
import {
  getLdapConfig,
  getLdapConfigView,
  defaultLdapConfig,
  isLdapKind,
  ldapConfigInputSchema,
  saveLdapConfig,
  toLdapConfig,
  type LdapRuntimeConfig,
} from './config';
import { testLdapConnection } from './test';

export const ldapAdminRouter = new Hono<AppEnv>();

function kindParam(c: AppContext): LdapKind {
  const kind = c.req.param('kind');
  if (!isLdapKind(kind)) throw new AppError(404, 'NOT_FOUND', 'Unbekannter Verzeichnisdienst (erlaubt: ldap, ad).');
  return kind;
}

function validationError(error: z.ZodError): AppError {
  const details = error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  const first = details[0]?.message ?? 'Ungültige Eingabe.';
  return new AppError(400, 'VALIDATION_ERROR', `Ungültige LDAP-Konfiguration: ${first}`, details);
}

ldapAdminRouter.get('/', async (c) => {
  const [ldap, ad] = await Promise.all([getLdapConfigView('ldap'), getLdapConfigView('ad')]);
  return c.json({ ldap, ad });
});

ldapAdminRouter.put('/:kind', async (c) => {
  const kind = kindParam(c);
  const parsed = ldapConfigInputSchema(kind).safeParse(await readJson(c));
  if (!parsed.success) throw validationError(parsed.error);
  const { view, passwordChange } = await saveLdapConfig(kind, parsed.data, ctxOf(c).user?.id ?? null);
  await audit(ctxOf(c), 'ldap.update', { type: 'ldap_settings', id: kind }, {
    enabled: view.enabled,
    host: view.host,
    port: view.port,
    security: view.security,
    rejectUnauthorized: view.rejectUnauthorized,
    bindPassword: passwordChange,
  });
  return c.json(view);
});

const testBodySchema = z.object({
  config: z.unknown().optional(),
  username: z.string().max(256, 'Benutzername ist zu lang.').optional(),
  password: z.string().max(1024, 'Passwort ist zu lang.').optional(),
});

/**
 * Gespeichertes Bind-Passwort nur dann für eine ungespeicherte Test-Konfiguration verwenden, wenn
 * Host, Port und Bind DN unverändert sind – sonst könnte das Passwort an einen fremden Server
 * gesendet werden ("LDAP pass-back").
 */
function mayReuseStoredPassword(stored: LdapRuntimeConfig, candidate: { host: string; port: number; bindDn: string }): boolean {
  return (
    stored.host.toLowerCase() === candidate.host.toLowerCase() &&
    stored.port === candidate.port &&
    stored.bindDn.toLowerCase() === candidate.bindDn.toLowerCase()
  );
}

ldapAdminRouter.post('/:kind/test', async (c) => {
  const kind = kindParam(c);
  const body = testBodySchema.safeParse(await readJson(c));
  if (!body.success) throw validationError(body.error);
  const { username, password } = body.data;

  const stored = await getLdapConfig(kind);
  let config: LdapRuntimeConfig;
  if (body.data.config !== undefined && body.data.config !== null) {
    const parsed = ldapConfigInputSchema(kind).safeParse(body.data.config);
    if (!parsed.success) throw validationError(parsed.error);
    const cfg = toLdapConfig(parsed.data);
    let bindPassword: string | null;
    if (parsed.data.bindPassword !== undefined) bindPassword = parsed.data.bindPassword || null;
    else bindPassword = stored && mayReuseStoredPassword(stored, cfg) ? stored.bindPassword : null;
    config = { ...cfg, bindPassword };
  } else {
    config = stored ?? { ...defaultLdapConfig(kind), bindPassword: null };
  }

  const creds = username || password ? { username: username ?? '', password: password ?? '' } : undefined;
  const result = await testLdapConnection(kind, config, creds);
  await audit(ctxOf(c), 'ldap.test', { type: 'ldap_settings', id: kind }, {
    ok: result.ok,
    unsavedConfig: body.data.config !== undefined && body.data.config !== null,
    host: config.host,
    withUser: !!creds,
    failedStep: result.steps.find((s) => !s.ok)?.name ?? null,
  });
  return c.json(result);
});
