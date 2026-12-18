/**
 * /api/admin – Benutzerverwaltung, Systemeinstellungen, Systeminfo, Audit-Logs.
 * Liefert bewusst KEINE Arbeitszeitdaten anderer Benutzer.
 * (LDAP-Konfiguration: ldapAdminRouter unter /api/admin/ldap)
 */
import { Router } from 'express';
import { z } from 'zod';
import { adminDeleteUser, adminUpdateUser, listUsers } from '../services/users';
import { getSystemInfo, getSystemSettings, testDatabase, updateSystemSettings } from '../services/system';
import { audit, listAuditLogs } from '../services/audit';
import { getOrgFeatures, setOrgFeatures } from '../services/features';
import { Errors } from '../errors';
import { idParam } from '../validation';

export const adminRouter = Router();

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

adminRouter.get('/users', async (_req, res) => {
  res.json(await listUsers());
});

adminRouter.patch('/users/:id', async (req, res) => {
  const { id } = idParam.parse(req.params);
  const patch = userPatchSchema.parse(req.body);
  if (patch.active === undefined && patch.role === undefined) throw Errors.validation('Keine Änderung angegeben.');
  const user = await adminUpdateUser(req.user!.id, id, patch);
  await audit(req, 'admin.user_updated', { type: 'user', id }, { ...patch });
  res.json(user);
});

adminRouter.delete('/users/:id', async (req, res) => {
  const { id } = idParam.parse(req.params);
  await adminDeleteUser(req.user!.id, id);
  await audit(req, 'admin.user_deleted', { type: 'user', id });
  res.status(204).end();
});

adminRouter.get('/system', async (_req, res) => {
  res.json(await getSystemSettings());
});

adminRouter.get('/features', async (_req, res) => {
  res.json(await getOrgFeatures());
});

adminRouter.put('/features', async (req, res) => {
  const input = featuresSchema.parse(req.body);
  const result = await setOrgFeatures(input);
  await audit(req, 'admin.features_updated', { type: 'system', id: 1 }, { compTime: input.compTime, overtime: input.overtime });
  res.json(result);
});

adminRouter.put('/system', async (req, res) => {
  const input = systemSchema.parse(req.body);
  const result = await updateSystemSettings(input);
  await audit(req, 'admin.system_updated', { type: 'system', id: 1 }, { registrationEnabled: input.registrationEnabled });
  res.json(result);
});

adminRouter.get('/system/info', async (_req, res) => {
  res.json(await getSystemInfo());
});

adminRouter.post('/system/db-test', async (_req, res) => {
  res.json(await testDatabase());
});

adminRouter.get('/audit-logs', async (req, res) => {
  const { limit, offset } = auditQuery.parse(req.query);
  res.json(await listAuditLogs(limit, offset));
});
