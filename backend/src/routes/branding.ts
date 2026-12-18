/**
 * /api/branding (öffentlich lesbar, damit Login-Seite Farbe und Logo zeigen kann)
 *   GET /        { accentColor, hasLogo, logoVersion }
 *   GET /logo    Bilddatei
 * /api/admin/branding (nur Administratoren)
 *   PUT  /        { accentColor: "#RRGGBB" | null }
 *   PUT  /name    { appName: string(1–40) | null }
 *   POST /logo    multipart "file" (PNG/JPEG/WebP, max. 512 KB)
 *   DELETE /logo
 */
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { audit } from '../services/audit';
import { MAX_LOGO_BYTES, getBranding, getLogo, removeLogo, setAccent, setAppName, setLogo } from '../services/branding';
import { Errors } from '../errors';

export const brandingPublicRouter = Router();
export const brandingAdminRouter = Router();

brandingPublicRouter.get('/', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.json(await getBranding());
});

brandingPublicRouter.get('/logo', async (req, res) => {
  const logo = await getLogo();
  if (!logo) throw Errors.notFound('Kein Logo vorhanden.');
  const etag = `"logo-${logo.version}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  if (req.headers['if-none-match'] === etag) return void res.status(304).end();
  res.type(logo.mime).send(logo.data);
});

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_LOGO_BYTES, files: 1, fields: 2, parts: 3 } }).single('file');
function receive(req: Request, res: Response): Promise<void> {
  return new Promise((resolve, reject) => {
    upload(req, res, (err: unknown) => {
      if (!err) return resolve();
      if (err instanceof multer.MulterError) {
        return reject(Errors.validation(err.code === 'LIMIT_FILE_SIZE' ? 'Das Logo ist zu groß (max. 512 KB).' : 'Ungültiger Datei-Upload.'));
      }
      reject(err);
    });
  });
}

const accentSchema = z.object({ accentColor: z.union([z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Bitte #RRGGBB angeben.'), z.null()]) }).strict();

brandingAdminRouter.put('/', async (req, res) => {
  const { accentColor } = accentSchema.parse(req.body);
  await setAccent(accentColor);
  await audit(req, 'branding.accent_changed', { type: 'branding', id: 1 });
  res.json(await getBranding());
});

// Name: höchstens 40 Zeichen, keine Steuerzeichen/Spitzklammern; null/leer = Standardname.
const nameSchema = z.object({
  appName: z.union([z.string().trim().max(40, 'Höchstens 40 Zeichen.').regex(/^[^\u0000-\u001f\u007f<>]*$/, 'Unzulässige Zeichen.'), z.null()]),
}).strict();

brandingAdminRouter.put('/name', async (req, res) => {
  const { appName } = nameSchema.parse(req.body);
  await setAppName(appName ? appName : null);
  await audit(req, 'branding.name_changed', { type: 'branding', id: 1 });
  res.json(await getBranding());
});

brandingAdminRouter.post('/logo', async (req, res) => {
  await receive(req, res);
  if (!req.file) throw Errors.validation('Bitte eine Bilddatei auswählen.');
  await setLogo(req.file.buffer);
  await audit(req, 'branding.logo_changed', { type: 'branding', id: 1 });
  res.json(await getBranding());
});

brandingAdminRouter.delete('/logo', async (req, res) => {
  await removeLogo();
  await audit(req, 'branding.logo_removed', { type: 'branding', id: 1 });
  res.json(await getBranding());
});
