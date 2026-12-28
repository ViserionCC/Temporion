/** Erscheinungsbild: Standard-Akzentfarbe und Logo (nur Rasterbilder; SVG ist wegen Skripten bewusst ausgeschlossen). */
import { eq, sql } from 'drizzle-orm';
import { branding, db } from '../db';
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
  const [r] = await db.select().from(branding).where(eq(branding.id, 1)).limit(1);
  return { accentColor: r?.defaultAccent ?? null, appName: r?.appName || DEFAULT_APP_NAME, hasLogo: !!r?.logoMime, logoVersion: Number(r?.logoVersion ?? 0) };
}

export async function getLogo(): Promise<{ mime: LogoMime; data: Buffer; version: number } | null> {
  const [r] = await db.select().from(branding).where(eq(branding.id, 1)).limit(1);
  if (!r?.logoMime || !r.logoData) return null;
  return { mime: r.logoMime as LogoMime, data: Buffer.from(r.logoData), version: Number(r.logoVersion) };
}

export async function setAccent(hex: string | null): Promise<void> {
  await db.update(branding).set({ defaultAccent: hex ? hex.toLowerCase() : null, updatedAt: new Date() }).where(eq(branding.id, 1));
}

export async function setAppName(name: string | null): Promise<void> {
  await db.update(branding).set({ appName: name, updatedAt: new Date() }).where(eq(branding.id, 1));
}

export async function setLogo(buf: Buffer): Promise<void> {
  if (buf.length > MAX_LOGO_BYTES) throw Errors.validation('Das Logo ist zu groß (max. 512 KB).');
  const mime = sniffLogo(buf);
  if (!mime) throw Errors.validation('Erlaubt sind PNG-, JPEG- und WebP-Bilder (kein SVG).');
  await db
    .update(branding)
    .set({ logoMime: mime, logoData: buf, logoVersion: sql`${branding.logoVersion} + 1`, updatedAt: new Date() })
    .where(eq(branding.id, 1));
}

export async function removeLogo(): Promise<void> {
  await db
    .update(branding)
    .set({ logoMime: null, logoData: null, logoVersion: sql`${branding.logoVersion} + 1`, updatedAt: new Date() })
    .where(eq(branding.id, 1));
}
