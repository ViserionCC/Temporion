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
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../http/ctx';
import { ctxOf, readJson, readUpload } from '../http/helpers';
import { audit } from '../services/audit';
import { MAX_LOGO_BYTES, getBranding, getLogo, removeLogo, setAccent, setAppName, setLogo } from '../services/branding';
import { Errors } from '../errors';

export const brandingPublicRouter = new Hono<AppEnv>();
export const brandingAdminRouter = new Hono<AppEnv>();

brandingPublicRouter.get('/', async (c) => {
  c.header('Cache-Control', 'no-cache');
  return c.json(await getBranding());
});

brandingPublicRouter.get('/logo', async (c) => {
  const logo = await getLogo();
  if (!logo) throw Errors.notFound('Kein Logo vorhanden.');
  const etag = `"logo-${logo.version}"`;
  const headers = {
    ETag: etag,
    'Cache-Control': 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  };
  if (c.req.header('if-none-match') === etag) return c.body(null, 304, headers);
  return c.body(new Uint8Array(logo.data), 200, { ...headers, 'Content-Type': logo.mime });
});

const accentSchema = z.object({ accentColor: z.union([z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Bitte #RRGGBB angeben.'), z.null()]) }).strict();

brandingAdminRouter.put('/', async (c) => {
  const { accentColor } = accentSchema.parse(await readJson(c));
  await setAccent(accentColor);
  await audit(ctxOf(c), 'branding.accent_changed', { type: 'branding', id: 1 });
  return c.json(await getBranding());
});

// Name: höchstens 40 Zeichen, keine Steuerzeichen/Spitzklammern; null/leer = Standardname.
const nameSchema = z.object({
  appName: z.union([z.string().trim().max(40, 'Höchstens 40 Zeichen.').regex(/^[^\u0000-\u001f\u007f<>]*$/, 'Unzulässige Zeichen.'), z.null()]),
}).strict();

brandingAdminRouter.put('/name', async (c) => {
  const { appName } = nameSchema.parse(await readJson(c));
  await setAppName(appName ? appName : null);
  await audit(ctxOf(c), 'branding.name_changed', { type: 'branding', id: 1 });
  return c.json(await getBranding());
});

brandingAdminRouter.post('/logo', async (c) => {
  const { file } = await readUpload(c);
  if (!file) throw Errors.validation('Bitte eine Bilddatei auswählen.');
  if (file.data.length > MAX_LOGO_BYTES) throw Errors.validation('Das Logo ist zu groß (max. 512 KB).');
  await setLogo(file.data);
  await audit(ctxOf(c), 'branding.logo_changed', { type: 'branding', id: 1 });
  return c.json(await getBranding());
});

brandingAdminRouter.delete('/logo', async (c) => {
  await removeLogo();
  await audit(ctxOf(c), 'branding.logo_removed', { type: 'branding', id: 1 });
  return c.json(await getBranding());
});
