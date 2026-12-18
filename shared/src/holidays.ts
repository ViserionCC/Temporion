/** Gesetzliche Feiertage in Österreich (bundesweit). */
import type { ISODate } from './types';
import { addDays, parseISODate, toISODate } from './dates';

/** Ostersonntag nach Gauß/Meeus (gregorianisch) */
export function easterSunday(year: number): ISODate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return toISODate(year, month, day);
}

const cache = new Map<number, Map<ISODate, string>>();

export function austrianHolidays(year: number): Map<ISODate, string> {
  const hit = cache.get(year);
  if (hit) return hit;
  const e = easterSunday(year);
  const list: Array<[ISODate, string]> = [
    [toISODate(year, 1, 1), 'Neujahr'],
    [toISODate(year, 1, 6), 'Heilige Drei Könige'],
    [addDays(e, 1), 'Ostermontag'],
    [toISODate(year, 5, 1), 'Staatsfeiertag'],
    [addDays(e, 39), 'Christi Himmelfahrt'],
    [addDays(e, 50), 'Pfingstmontag'],
    [addDays(e, 60), 'Fronleichnam'],
    [toISODate(year, 8, 15), 'Mariä Himmelfahrt'],
    [toISODate(year, 10, 26), 'Nationalfeiertag'],
    [toISODate(year, 11, 1), 'Allerheiligen'],
    [toISODate(year, 12, 8), 'Mariä Empfängnis'],
    [toISODate(year, 12, 25), 'Christtag'],
    [toISODate(year, 12, 26), 'Stefanitag'],
  ];
  const map = new Map(list);
  cache.set(year, map);
  return map;
}

export function publicHolidayName(date: ISODate): string | null {
  return austrianHolidays(parseISODate(date).y).get(date) ?? null;
}
