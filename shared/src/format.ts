/** Anzeigeformate (deutsch, 24h, TT.MM.JJJJ) */
import type { ISODate } from './types';
import { parseISODate } from './dates';

/** "2026-03-27" -> "27.03.2026" */
export function formatDateDE(date: ISODate): string {
  const { y, m, d } = parseISODate(date);
  return `${String(d).padStart(2, '0')}.${String(m).padStart(2, '0')}.${y}`;
}

/** "27.03.2026" -> "2026-03-27" (null bei ungültiger Eingabe) */
export function parseDateDE(s: string): ISODate | null {
  const m = /^\s*(\d{1,2})\.(\d{1,2})\.(\d{4})\s*$/.exec(s);
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const { y, m: mo, d } = parseISODate(iso);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? iso : null;
}

/** Minuten -> "7:30", "-1:05", "0:00" */
export function formatMinutes(min: number, opts: { sign?: boolean } = {}): string {
  const neg = min < 0;
  const a = Math.abs(Math.round(min));
  const s = `${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
  if (neg) return `−${s}`;
  return opts.sign && min > 0 ? `+${s}` : s;
}

/** Minuten -> "7,50" Stunden (dezimal, deutsch) */
export function formatHoursDecimal(min: number, digits = 2): string {
  return (min / 60).toFixed(digits).replace('.', ',');
}
