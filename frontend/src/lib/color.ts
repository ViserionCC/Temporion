import { HEX_COLOR_RE } from '@azb/shared';

export function isHexColor(s: unknown): s is string {
  return typeof s === 'string' && HEX_COLOR_RE.test(s);
}

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Relative Luminanz nach WCAG 2.x */
export function relativeLuminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Vordergrundfarbe für Flächen in der Akzentfarbe: weiß, solange der Kontrast
 * mindestens 3:1 erreicht oder besser als Schwarz ist – sonst fast schwarz.
 */
export function accentForeground(hex: string): '#ffffff' | '#09090b' {
  const white = contrastRatio(hex, '#ffffff');
  const black = contrastRatio(hex, '#000000');
  return white >= 3 || white >= black ? '#ffffff' : '#09090b';
}

/** Normalisiert Eingaben wie "4f46e5", "#4F46E5", "#abc" -> "#4f46e5" bzw. null */
export function normalizeHex(input: string): string | null {
  let s = input.trim().toLowerCase();
  if (!s.startsWith('#')) s = `#${s}`;
  if (/^#[0-9a-f]{3}$/.test(s)) s = `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return /^#[0-9a-f]{6}$/.test(s) ? s : null;
}
