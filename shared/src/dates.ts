/**
 * Zeitzonen-sichere Datumsfunktionen auf Basis reiner Kalenderdaten (ISO "YYYY-MM-DD").
 * Intern wird ausschließlich mit UTC-Mitternacht gerechnet, damit Sommer-/Winterzeit
 * keine Tage verschiebt.
 */
import type { ISODate, Weekday } from './types';

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidISODate(s: unknown): s is ISODate {
  if (typeof s !== 'string') return false;
  const m = ISO_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1) return false;
  return d <= daysInMonth(y, mo);
}

export function parseISODate(s: ISODate): { y: number; m: number; d: number } {
  const m = ISO_RE.exec(s);
  if (!m) throw new Error(`Ungültiges Datum: ${s}`);
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

export function toISODate(y: number, m: number, d: number): ISODate {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function toUTC(s: ISODate): number {
  const { y, m, d } = parseISODate(s);
  return Date.UTC(y, m - 1, d);
}

function fromUTC(t: number): ISODate {
  const dt = new Date(t);
  return toISODate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function addDays(s: ISODate, n: number): ISODate {
  return fromUTC(toUTC(s) + n * 86400000);
}

export function diffDays(a: ISODate, b: ISODate): number {
  return Math.round((toUTC(b) - toUTC(a)) / 86400000);
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function weekdayOf(s: ISODate): Weekday {
  const js = new Date(toUTC(s)).getUTCDay(); // 0 = So
  return (js === 0 ? 7 : js) as Weekday;
}

export function startOfWeek(s: ISODate): ISODate {
  return addDays(s, 1 - weekdayOf(s));
}

export function startOfMonth(s: ISODate): ISODate {
  const { y, m } = parseISODate(s);
  return toISODate(y, m, 1);
}

export function endOfMonth(s: ISODate): ISODate {
  const { y, m } = parseISODate(s);
  return toISODate(y, m, daysInMonth(y, m));
}

/** ISO-Kalenderwoche */
export function isoWeek(s: ISODate): { year: number; week: number } {
  const thursday = addDays(s, 4 - weekdayOf(s));
  const { y } = parseISODate(thursday);
  const week = Math.floor(diffDays(toISODate(y, 1, 1), thursday) / 7) + 1;
  return { year: y, week };
}

/** Alle Tage von from bis to (inklusive) */
export function eachDay(from: ISODate, to: ISODate): ISODate[] {
  const out: ISODate[] = [];
  const n = diffDays(from, to);
  for (let i = 0; i <= n; i++) out.push(addDays(from, i));
  return out;
}

/** Heutiges Datum in einer IANA-Zeitzone (Standard Europe/Vienna) */
export function todayInTimeZone(timeZone = 'Europe/Vienna', now: Date = new Date()): ISODate {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export const MONTH_NAMES_DE = [
  'Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni',
  'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
];
export const MONTH_SHORT_DE = ['Jän', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
export const WEEKDAY_NAMES_DE: Record<Weekday, string> = {
  1: 'Montag', 2: 'Dienstag', 3: 'Mittwoch', 4: 'Donnerstag', 5: 'Freitag', 6: 'Samstag', 7: 'Sonntag',
};
export const WEEKDAY_SHORT_DE: Record<Weekday, string> = {
  1: 'Mo', 2: 'Di', 3: 'Mi', 4: 'Do', 5: 'Fr', 6: 'Sa', 7: 'So',
};
