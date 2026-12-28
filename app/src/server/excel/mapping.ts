/**
 * Reine Hilfsfunktionen (ohne DB) für den Excel-Export: Zeitraum aus der Anfrage bestimmen,
 * DaySummaries in die Export-Eingabe umwandeln, Dateinamen bilden.
 */
import { z } from 'zod';
import {
  daysInMonth, diffDays, endOfMonth, isValidISODate, parseISODate, startOfMonth, toISODate,
  type DaySummary, type ExportMode, type ISODate,
} from '@azb/shared';
import { AppError } from '../errors';
import type { ExcelExportDay, ExcelExportMonth } from './bridge';

/** Höchstens so viele Monatsblätter pro Datei (entspricht MAX_MONTHS im Python-Modul) */
export const MAX_EXPORT_MONTHS = 240;
export const FILE_PREFIX = 'Arbeitszeitaufzeichnung';

const year = z.coerce.number().int().min(1900).max(9999);
const isoDate = z.string().refine((s) => isValidISODate(s), 'Ungültiges Datum (JJJJ-MM-TT).');

export const exportQuerySchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('month'), year, month: z.coerce.number().int().min(1).max(12) }),
  z.object({ mode: z.literal('year'), year }),
  z.object({ mode: z.literal('range'), from: isoDate, to: isoDate }),
  z.object({ mode: z.literal('all') }),
]);
export type ExportQuery = z.infer<typeof exportQuerySchema>;

export interface ExportRange {
  mode: ExportMode;
  from: ISODate;
  to: ISODate;
  fileName: string;
}

/**
 * Zeitraum + Dateiname. Für mode=all werden die Datumsangaben der vorhandenen Einträge benötigt
 * (Export von Monatsanfang des ersten bis Monatsende des letzten Eintrags).
 */
export function resolveExportRange(q: ExportQuery, recordDates: ISODate[] = []): ExportRange {
  switch (q.mode) {
    case 'month': {
      const from = toISODate(q.year, q.month, 1);
      return {
        mode: 'month', from, to: toISODate(q.year, q.month, daysInMonth(q.year, q.month)),
        fileName: `${FILE_PREFIX}_${from.slice(0, 7)}.xlsx`,
      };
    }
    case 'year':
      return {
        mode: 'year', from: toISODate(q.year, 1, 1), to: toISODate(q.year, 12, 31),
        fileName: `${FILE_PREFIX}_${String(q.year).padStart(4, '0')}.xlsx`,
      };
    case 'range': {
      if (q.from > q.to) throw new AppError(400, 'VALIDATION_ERROR', 'Das Startdatum muss vor dem Enddatum liegen.');
      checkMonthCount(q.from, q.to);
      return { mode: 'range', from: q.from, to: q.to, fileName: `${FILE_PREFIX}_${q.from}_bis_${q.to}.xlsx` };
    }
    case 'all': {
      if (!recordDates.length) throw new AppError(404, 'NOT_FOUND', 'Es sind noch keine Einträge für den Export vorhanden.');
      const sorted = [...recordDates].sort();
      const from = startOfMonth(sorted[0]);
      const to = endOfMonth(sorted[sorted.length - 1]);
      checkMonthCount(from, to);
      return { mode: 'all', from, to, fileName: `${FILE_PREFIX}_gesamt.xlsx` };
    }
  }
}

function monthCount(from: ISODate, to: ISODate): number {
  const a = parseISODate(from);
  const b = parseISODate(to);
  return (b.y - a.y) * 12 + (b.m - a.m) + 1;
}

function checkMonthCount(from: ISODate, to: ISODate): void {
  if (monthCount(from, to) > MAX_EXPORT_MONTHS || diffDays(from, to) < 0) {
    throw new AppError(400, 'VALIDATION_ERROR', `Der Zeitraum darf höchstens ${MAX_EXPORT_MONTHS} Monate umfassen.`);
  }
}

/** DaySummary (aus buildDaySummaries) -> Exporttag. */
export function toExportDay(s: DaySummary): ExcelExportDay {
  const r = s.record;
  return {
    date: s.date,
    hasRecord: r !== null,
    intervals: r?.intervals ?? [],
    breakMode: r?.breakMode ?? 'none',
    breaks: r?.breaks ?? [],
    breakMinutes: r?.breakMinutes ?? 0,
    netMinutes: s.calc.netMinutes,
    actualMinutes: s.calc.actualMinutes,
    absence: r?.absence
      ? { type: r.absence.type, creditedMinutes: s.calc.creditedMinutes, note: r.absence.note ?? '' }
      : null,
    note: r?.note ?? '',
    holidayName: s.publicHoliday,
  };
}

/** Gruppiert Tageszusammenfassungen (aufsteigend) nach Monat – ein Monat = ein Blatt. */
export function summariesToMonths(summaries: DaySummary[]): ExcelExportMonth[] {
  const months = new Map<string, ExcelExportMonth>();
  for (const s of summaries) {
    const key = s.date.slice(0, 7);
    let m = months.get(key);
    if (!m) {
      const { y, m: mo } = parseISODate(s.date);
      m = { year: y, month: mo, days: [] };
      months.set(key, m);
    }
    m.days.push(toExportDay(s));
  }
  return [...months.keys()].sort().map((k) => months.get(k)!);
}

/** Content-Disposition mit ASCII-Fallback und RFC 5987-Kodierung. */
export function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
