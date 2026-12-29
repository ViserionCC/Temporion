import { isValidHHMM, minutesToHHMM, parseDateDE, parseHHMM, todayInTimeZone } from '@azb/shared';
import type { ISODate } from '@azb/shared';

/**
 * Normalisiert eine Uhrzeiteingabe auf "HH:MM" (24 h).
 * Erlaubt: "8" → 08:00, "830" → 08:30, "0830" → 08:30, "8:30", "8.30", "8,30", "24:00".
 * Liefert null bei ungültiger Eingabe, '' bei leerer Eingabe.
 */
export function normalizeTime(raw: string): string | null {
  const s = raw.trim();
  if (!s) return '';
  let h: number;
  let m: number;
  let match: RegExpExecArray | null;
  if ((match = /^(\d{1,2})[:.,](\d{1,2})$/.exec(s))) {
    h = Number(match[1]);
    m = match[2].length === 1 ? Number(match[2]) * 10 : Number(match[2]);
  } else if ((match = /^(\d{1,2})$/.exec(s))) {
    h = Number(match[1]);
    m = 0;
  } else if ((match = /^(\d)(\d{2})$/.exec(s))) {
    h = Number(match[1]);
    m = Number(match[2]);
  } else if ((match = /^(\d{2})(\d{2})$/.exec(s))) {
    h = Number(match[1]);
    m = Number(match[2]);
  } else {
    return null;
  }
  if (h === 24 && m === 0) return '24:00';
  if (h > 23 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Verschiebt eine gültige Uhrzeit um delta Minuten (zyklisch innerhalb 00:00–23:59). */
export function shiftTime(value: string, delta: number): string {
  const base = isValidHHMM(value) ? parseHHMM(value) % 1440 : 8 * 60;
  return minutesToHHMM(base + delta);
}

/**
 * Normalisiert eine Datumseingabe (TT.MM.JJJJ) zu ISO.
 * Erlaubt zusätzlich "1.2.2026", "01022026", "1.2.26" und "1.2." (aktuelles Jahr).
 */
export function normalizeDate(raw: string, currentYear = Number(todayInTimeZone().slice(0, 4))): ISODate | null {
  const s = raw.trim();
  if (!s) return null;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s))) return parseDateDE(s);
  if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{2})$/.exec(s))) return parseDateDE(`${m[1]}.${m[2]}.20${m[3]}`);
  if ((m = /^(\d{1,2})\.(\d{1,2})\.?$/.exec(s))) return parseDateDE(`${m[1]}.${m[2]}.${currentYear}`);
  if ((m = /^(\d{2})(\d{2})(\d{4})$/.exec(s))) return parseDateDE(`${m[1]}.${m[2]}.${m[3]}`);
  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s))) return parseDateDE(`${m[3]}.${m[2]}.${m[1]}`);
  return null;
}

/**
 * Dauer "H:MM" (auch "-1:30", "+2:00", "7,5" Stunden, "8" Stunden) → Minuten. null bei ungültiger Eingabe.
 */
export function parseDuration(raw: string, { allowNegative = false } = {}): number | null {
  let s = raw.trim().replace('−', '-');
  if (!s) return null;
  let sign = 1;
  if (s.startsWith('-') || s.startsWith('+')) {
    if (s.startsWith('-')) {
      if (!allowNegative) return null;
      sign = -1;
    }
    s = s.slice(1).trim();
  }
  let m: RegExpExecArray | null;
  if ((m = /^(\d{1,4}):(\d{2})$/.exec(s))) {
    const min = Number(m[2]);
    if (min > 59) return null;
    return sign * (Number(m[1]) * 60 + min);
  }
  if ((m = /^(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(s))) {
    const hours = Number(`${m[1]}.${m[2] ?? '0'}`);
    return sign * Math.round(hours * 60);
  }
  return null;
}
