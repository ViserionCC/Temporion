/**
 * /api/admin – Benutzerverwaltung, Systemeinstellungen, Systeminfo, Audit-Logs.
 * Liefert bewusst KEINE Arbeitszeitdaten anderer Benutzer.
 * (LDAP-Konfiguration: ldapAdminRouter unter /api/admin/ldap)
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { adminDeleteUser, adminUpdateUser, listUsers } from '../services/users';
import { getSystemInfo, getSystemSettings, testDatabase, updateSystemSettings } from '../services/system';
import { audit, listAuditLogs } from '../services/audit';
import { getOrgFeatures, setOrgFeatures } from '../services/features';
import { Errors } from '../errors';
import type { AppEnv } from '../http/ctx';
import { ctxOf, readJson, userOf } from '../http/helpers';
import { idParam } from '../validation';

export const adminRouter = new Hono<AppEnv>();

const userPatchSchema = z
  .object({
    active: z.boolean().optional(),
    role: z.enum(['admin', 'user']).optional(),
  })
  .strict();

const featuresSchema = z.object({ compTime: z.boolean(), overtime: z.boolean() }).strict();

const systemSchema = z.object({ registrationEnabled: z.boolean() }).strict();

const auditQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).max(10_000_000).optional().default(0),
});

adminRouter.get('/users', async (c) => {
  return c.json(await listUsers());
});

adminRouter.patch('/users/:id', async (c) => {
  const { id } = idParam.parse(c.req.param());
  const patch = userPatchSchema.parse(await readJson(c));
  if (patch.active === undefined && patch.role === undefined) throw Errors.validation('Keine Änderung angegeben.');
  const user = await adminUpdateUser(userOf(c).id, id, patch);
  await audit(ctxOf(c), 'admin.user_updated', { type: 'user', id }, { ...patch });
  return c.json(user);
});

adminRouter.delete('/users/:id', async (c) => {
  const { id } = idParam.parse(c.req.param());
  await adminDeleteUser(userOf(c).id, id);
  await audit(ctxOf(c), 'admin.user_deleted', { type: 'user', id });
  return c.body(null, 204);
});

adminRouter.get('/system', async (c) => {
  return c.json(await getSystemSettings());
});

adminRouter.get('/features', async (c) => {
  return c.json(await getOrgFeatures());
});

adminRouter.put('/features', async (c) => {
  const input = featuresSchema.parse(await readJson(c));
  const result = await setOrgFeatures(input);
  await audit(ctxOf(c), 'admin.features_updated', { type: 'system', id: 1 }, { compTime: input.compTime, overtime: input.overtime });
  return c.json(result);
});

adminRouter.put('/system', async (c) => {
  const input = systemSchema.parse(await readJson(c));
  const result = await updateSystemSettings(input);
  await audit(ctxOf(c), 'admin.system_updated', { type: 'system', id: 1 }, { registrationEnabled: input.registrationEnabled });
  return c.json(result);
});

adminRouter.get('/system/info', async (c) => {
  return c.json(await getSystemInfo());
});

adminRouter.post('/system/db-test', async (c) => {
  return c.json(await testDatabase());
});

adminRouter.get('/audit-logs', async (c) => {
  const { limit, offset } = auditQuery.parse(c.req.query());
  return c.json(await listAuditLogs(limit, offset));
});
