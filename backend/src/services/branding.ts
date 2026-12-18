/** Erscheinungsbild: Standard-Akzentfarbe und Logo (nur Rasterbilder; SVG ist wegen Skripten bewusst ausgeschlossen). */
import { db, tbl } from '../db/knex';
import { DEFAULT_APP_NAME } from '@azb/shared';
import { Errors } from '../errors';

export const MAX_LOGO_BYTES = 512 * 1024;

export type LogoMime = 'image/png' | 'image/jpeg' | 'image/webp';

/** Erkennt das Format an den Magic Bytes (der vom Client gesendete Typ wird ignoriert). */
export function sniffLogo(buf: Buffer): LogoMime | null {
  if (buf.length > 12 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

export interface BrandingInfo {
  accentColor: string | null;
  appName: string;
  hasLogo: boolean;
  logoVersion: number;
}

export async function getBranding(): Promise<BrandingInfo> {
  const r = await db(tbl('branding')).where({ id: 1 }).first('default_accent', 'logo_mime', 'logo_version', 'app_name');
  return { accentColor: r?.default_accent ?? null, appName: r?.app_name || DEFAULT_APP_NAME, hasLogo: !!r?.logo_mime, logoVersion: Number(r?.logo_version ?? 0) };
}

export async function getLogo(): Promise<{ mime: LogoMime; data: Buffer; version: number } | null> {
  const r = await db(tbl('branding')).where({ id: 1 }).first('logo_mime', 'logo_data', 'logo_version');
  if (!r?.logo_mime || !r.logo_data) return null;
  return { mime: r.logo_mime as LogoMime, data: Buffer.from(r.logo_data), version: Number(r.logo_version) };
}

export async function setAccent(hex: string | null): Promise<void> {
  await db(tbl('branding')).where({ id: 1 }).update({ default_accent: hex ? hex.toLowerCase() : null, updated_at: new Date() });
}

export async function setAppName(name: string | null): Promise<void> {
  await db(tbl('branding')).where({ id: 1 }).update({ app_name: name, updated_at: new Date() });
}

export async function setLogo(buf: Buffer): Promise<void> {
  if (buf.length > MAX_LOGO_BYTES) throw Errors.validation('Das Logo ist zu groß (max. 512 KB).');
  const mime = sniffLogo(buf);
  if (!mime) throw Errors.validation('Erlaubt sind PNG-, JPEG- und WebP-Bilder (kein SVG).');
  await db(tbl('branding')).where({ id: 1 }).update({
    logo_mime: mime,
    logo_data: buf,
    logo_version: db.raw('logo_version + 1'),
    updated_at: new Date(),
  });
}

export async function removeLogo(): Promise<void> {
  await db(tbl('branding')).where({ id: 1 }).update({
    logo_mime: null,
    logo_data: null,
    logo_version: db.raw('logo_version + 1'),
    updated_at: new Date(),
  });
}
