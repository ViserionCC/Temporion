/**
 * Excel-Vorlagen (je Unternehmen oder für alle).
 *
 * /api/templates (angemeldete Benutzer, nur lesen)
 *   GET /                     Liste der fertig zugeordneten Vorlagen (für die Auswahl im Export)
 * /api/admin/templates (Systemadministratoren: alle; Organisationsadmins: nur eigenes Unternehmen)
 *   GET    /                  Liste aller Vorlagen
 *   GET    /default/file      mitgelieferte Standardvorlage (unverändertes Original) herunterladen
 *   POST   /                  multipart "file" (.xlsx, max. 5 MB) + Feld "name", für Systemadministratoren optional "organizationId"
 *   GET    /:id               Details inkl. Zuordnung
 *   GET    /:id/preview?sheet Zellvorschau (Blätter, Spalten, Raster)
 *   PUT    /:id               { name?, mapping? }
 *   DELETE /:id
 */
import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import { z } from 'zod';
import { inspectTemplate, templateMappingSchema } from '../excel/bridge';
import { audit } from '../services/audit';
import { createTemplate, deleteTemplate, getTemplate, exportScope, getTemplateFile, listTemplates, manageScope, MAX_TEMPLATE_BYTES, updateTemplate } from '../services/templates';
import { getConfig } from '../config';
import { Errors } from '../errors';
import type { AppEnv } from '../http/ctx';
import { ctxOf, readJson, readUpload, userOf } from '../http/helpers';

export const templatesRouter = new Hono<AppEnv>();
export const templatesAdminRouter = new Hono<AppEnv>();

const idParams = z.object({ id: z.string().uuid('Ungültige Vorlage.') });
const nameSchema = z.string().trim().min(1, 'Bitte einen Namen angeben.').max(80);

// Die Standardvorlage ist Teil der Anwendung (kein Benutzerinhalt); der Download liefert das unveränderte Original.
templatesAdminRouter.get('/default/file', async (c) => {
  const data = await readFile(getConfig().templatePath);
  return c.body(new Uint8Array(data), 200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': 'attachment; filename="Arbeitszeitaufzeichnung_Vorlage.xlsx"',
    'Cache-Control': 'no-store',
  });
});

templatesRouter.get('/', async (c) => c.json({ templates: await listTemplates(exportScope(userOf(c)), true) }));

templatesAdminRouter.get('/', async (c) => c.json({ templates: await listTemplates(manageScope(userOf(c))) }));

templatesAdminRouter.post('/', async (c) => {
  const { file, fields } = await readUpload(c);
  if (!file) throw Errors.validation('Bitte eine Excel-Datei (.xlsx) auswählen.');
  if (file.data.length > MAX_TEMPLATE_BYTES) throw Errors.validation('Die Datei ist zu groß (max. 5 MB).');
  if (!/\.xlsx$/i.test(file.name ?? '')) throw Errors.validation('Nur .xlsx-Dateien sind als Vorlage erlaubt.');
  const fallback = (file.name ?? 'Vorlage').replace(/\.xlsx$/i, '');
  const name = nameSchema.parse(fields.name && fields.name.trim() ? fields.name : fallback);
  await inspectTemplate(file.data); // lehnt Makros, Zip-Bomben und Nicht-Excel-Dateien ab
  const organizationId = z.coerce.number().int().positive('Ungültiges Unternehmen.').nullable().parse(fields.organizationId || null);
  const created = await createTemplate(userOf(c), name, file.data, organizationId);
  await audit(ctxOf(c), 'template.created', { type: 'template', id: created.id });
  return c.json({ template: created }, 201);
});

templatesAdminRouter.get('/:id', async (c) => {
  const { id } = idParams.parse(c.req.param());
  return c.json({ template: await getTemplate(id, manageScope(userOf(c))) });
});

templatesAdminRouter.get('/:id/preview', async (c) => {
  const { id } = idParams.parse(c.req.param());
  const sheet = z.string().max(31).optional().parse(c.req.query('sheet'));
  const file = await getTemplateFile(id, manageScope(userOf(c)));
  c.header('Cache-Control', 'no-store');
  return c.json(await inspectTemplate(file, sheet));
});

templatesAdminRouter.put('/:id', async (c) => {
  const { id } = idParams.parse(c.req.param());
  const body = z.object({ name: nameSchema.optional(), mapping: templateMappingSchema.optional() }).strict().parse(await readJson(c));
  const updated = await updateTemplate(id, manageScope(userOf(c)), body);
  await audit(ctxOf(c), 'template.updated', { type: 'template', id });
  return c.json({ template: updated });
});

templatesAdminRouter.delete('/:id', async (c) => {
  const { id } = idParams.parse(c.req.param());
  await deleteTemplate(id, manageScope(userOf(c)));
  await audit(ctxOf(c), 'template.deleted', { type: 'template', id });
  return c.body(null, 204);
});
