/**
 * Excel-Vorlagen der Organisation.
 *
 * /api/templates (angemeldete Benutzer, nur lesen)
 *   GET /                     Liste der fertig zugeordneten Vorlagen (für die Auswahl im Export)
 * /api/admin/templates (nur Administratoren)
 *   GET    /                  Liste aller Vorlagen
 *   GET    /default/file      mitgelieferte Standardvorlage (unverändertes Original) herunterladen
 *   POST   /                  multipart "file" (.xlsx, max. 5 MB) + Feld "name"
 *   GET    /:id               Details inkl. Zuordnung
 *   GET    /:id/preview?sheet Zellvorschau (Blätter, Spalten, Raster)
 *   PUT    /:id               { name?, mapping? }
 *   DELETE /:id
 */
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { inspectTemplate, templateMappingSchema } from '../excel/bridge';
import { audit } from '../services/audit';
import { createTemplate, deleteTemplate, getTemplate, getTemplateFile, listTemplates, MAX_TEMPLATE_BYTES, updateTemplate } from '../services/templates';
import { getConfig } from '../config';
import { Errors } from '../errors';

export const templatesRouter = Router();
export const templatesAdminRouter = Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_TEMPLATE_BYTES, files: 1, fields: 4, parts: 5 } }).single('file');

function receiveFile(req: Request, res: Response): Promise<void> {
  return new Promise((resolve, reject) => {
    upload(req, res, (err: unknown) => {
      if (!err) return resolve();
      if (err instanceof multer.MulterError) {
        return reject(Errors.validation(err.code === 'LIMIT_FILE_SIZE' ? 'Die Datei ist zu groß (max. 5 MB).' : 'Ungültiger Datei-Upload.'));
      }
      reject(err);
    });
  });
}

const idParams = z.object({ id: z.string().uuid('Ungültige Vorlage.') });
const nameSchema = z.string().trim().min(1, 'Bitte einen Namen angeben.').max(80);

// Die Standardvorlage ist Teil der Anwendung (kein Benutzerinhalt); der Download liefert das unveränderte Original.
templatesAdminRouter.get('/default/file', (_req, res, next) => {
  res.download(getConfig().templatePath, 'Arbeitszeitaufzeichnung_Vorlage.xlsx', (err) => { if (err) next(err); });
});

templatesRouter.get('/', async (_req, res) => {
  res.json({ templates: await listTemplates(true) });
});

templatesAdminRouter.get('/', async (_req, res) => {
  res.json({ templates: await listTemplates() });
});

templatesAdminRouter.post('/', async (req, res) => {
  await receiveFile(req, res);
  const file = req.file;
  if (!file) throw Errors.validation('Bitte eine Excel-Datei (.xlsx) auswählen.');
  if (!/\.xlsx$/i.test(file.originalname ?? '')) throw Errors.validation('Nur .xlsx-Dateien sind als Vorlage erlaubt.');
  const fallback = (file.originalname ?? 'Vorlage').replace(/\.xlsx$/i, '');
  const name = nameSchema.parse(typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name : fallback);
  await inspectTemplate(file.buffer); // lehnt Makros, Zip-Bomben und Nicht-Excel-Dateien ab
  const created = await createTemplate(req.user!.id, name, file.buffer);
  await audit(req, 'template.created', { type: 'template', id: created.id });
  res.status(201).json({ template: created });
});

templatesAdminRouter.get('/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  res.json({ template: await getTemplate(id) });
});

templatesAdminRouter.get('/:id/preview', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const sheet = z.string().max(31).optional().parse(typeof req.query.sheet === 'string' ? req.query.sheet : undefined);
  const file = await getTemplateFile(id);
  res.setHeader('Cache-Control', 'no-store');
  res.json(await inspectTemplate(file, sheet));
});

templatesAdminRouter.put('/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const body = z.object({ name: nameSchema.optional(), mapping: templateMappingSchema.optional() }).strict().parse(req.body);
  const updated = await updateTemplate(id, body);
  await audit(req, 'template.updated', { type: 'template', id });
  res.json({ template: updated });
});

templatesAdminRouter.delete('/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  await deleteTemplate(id);
  await audit(req, 'template.deleted', { type: 'template', id });
  res.status(204).end();
});
