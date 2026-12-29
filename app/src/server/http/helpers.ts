/** Kleine Hilfen für Hono-Routen: JSON-Body, Datei-Upload, Kontext. */
import { Errors } from '../errors';
import type { AppContext, ReqCtx } from './ctx';

export const MAX_JSON_BYTES = 1024 * 1024;

/** Liest den JSON-Body (leer ⇒ {}). Ungültiges JSON ⇒ 400, zu groß ⇒ 413. */
export async function readJson(c: AppContext): Promise<unknown> {
  const len = Number(c.req.header('content-length') ?? 0);
  if (len > MAX_JSON_BYTES) throw tooLarge();
  const text = await c.req.text();
  if (text.length > MAX_JSON_BYTES) throw tooLarge();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Errors.validation('Ungültiges JSON im Anfragekörper.');
  }
}

function tooLarge() {
  const e = Errors.validation('Die Anfrage ist zu groß.');
  return Object.assign(e, { status: 413 });
}

/** Liest multipart/form-data: genau eine Datei (Feld `file`) plus einfache Textfelder. Die Größe begrenzt die bodyLimit-Middleware. */
export async function readUpload(c: AppContext): Promise<{ file: { name: string; type: string; data: Buffer } | null; fields: Record<string, string> }> {
  const ct = c.req.header('content-type') ?? '';
  if (!ct.toLowerCase().startsWith('multipart/form-data')) throw Errors.validation('Erwartet wird ein Datei-Upload (multipart/form-data).');
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    throw Errors.validation('Ungültiger Datei-Upload.');
  }
  const fields: Record<string, string> = {};
  let file: { name: string; type: string; data: Buffer } | null = null;
  for (const [key, value] of form.entries()) {
    if (typeof value === 'string') fields[key] = value.slice(0, 500);
    else if (key === 'file' && !file) file = { name: value.name, type: value.type, data: Buffer.from(await value.arrayBuffer()) };
  }
  return { file, fields };
}

export const ctxOf = (c: AppContext): ReqCtx => c.get('ctx');

/** Zwingend angemeldeter Benutzer (nach requireAuth immer gesetzt). */
export function userOf(c: AppContext) {
  const u = c.get('ctx').user;
  if (!u) throw Errors.unauthorized();
  return u;
}
