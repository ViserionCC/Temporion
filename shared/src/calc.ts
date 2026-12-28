/**
 * Zentrale Arbeitszeit-Berechnungslogik. Wird von Backend (Kennzahlen, Validierung)
 * und Frontend (Live-Vorschau) identisch verwendet.
 *
 * Regeln:
 *  - Ein Tag hat 0..n Arbeitsintervalle in chronologischer Reihenfolge.
 *    Ein Ende <= Beginn bedeutet "über Mitternacht" (+24 h).
 *    Der nächste Beginn liegt immer nach dem vorherigen Ende (ggf. nach Mitternacht).
 *    Die Gesamtspanne darf 24 h nicht überschreiten.
 *  - Lücken zwischen Intervallen sind Pausen (wie in der bisherigen Excel-Datei).
 *  - Zusätzliche Pausen: explizit (von–bis, innerhalb eines Intervalls) oder pauschal (Minuten).
 *  - Abwesenheit: Gutschrift = creditedMinutes ?? defaultCreditMinutes (Soll des Tages; Zeitausgleich 0;
 *    Arztbesuch = auf das Soll fehlende Zeit).
 *  - Ist = Netto + Gutschrift, Differenz = Ist − Soll.
 *  - Ein Eintrag gehört zum Datum seines ersten Arbeitsbeginns.
 */
import type {
  AbsenceType, BalancePoint, ChartPoint, DashboardData, DayComputation, DayInput, DayRecord,
  DayStatus, DaySummary, ISODate, PeriodSummary, TimeRange, UserSettings, Weekday,
} from './types';
import { ABSENCE_TYPES } from './types';
import {
  addDays, daysInMonth, eachDay, endOfMonth, isoWeek, isValidISODate, MONTH_SHORT_DE, parseISODate,
  startOfMonth, startOfWeek, toISODate, weekdayOf,
} from './dates';
import { publicHolidayName } from './holidays';
import { emptyDayInput } from './defaults';

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$|^24:00$/;
const DAY = 1440;

export function isValidHHMM(s: unknown): s is string {
  return typeof s === 'string' && HHMM_RE.test(s);
}

/** "HH:mm" -> Minuten seit 0:00 (0..1440) */
export function parseHHMM(s: string): number {
  if (!isValidHHMM(s)) throw new Error(`Ungültige Uhrzeit: ${s}`);
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
}

/** Minuten (beliebig, auch > 1440) -> "HH:mm" innerhalb eines Tages */
export function minutesToHHMM(min: number): string {
  const m = ((Math.round(min) % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export interface PlacedRange {
  start: number; // Minuten ab 0:00 des Eintragsdatums
  end: number; // kann > 1440 sein
}

/** Legt Arbeitsintervalle auf eine durchgehende Zeitachse (über Mitternacht hinweg). */
export function placeIntervals(intervals: TimeRange[]): PlacedRange[] {
  const out: PlacedRange[] = [];
  let cursor = -1;
  for (const iv of intervals) {
    let s = parseHHMM(iv.start);
    let e = parseHHMM(iv.end);
    if (s === DAY) s = 0;
    if (cursor >= 0) {
      while (s < cursor) s += DAY;
    }
    // Ende relativ zum Beginn
    const eBase = e === DAY ? DAY : e;
    e = s - (s % DAY) + eBase;
    while (e <= s) e += DAY;
    out.push({ start: s, end: e });
    cursor = e;
  }
  return out;
}

/** Validiert eine Tageseingabe. Liefert deutsche Fehlermeldungen (leer = gültig). */
export function validateDayInput(input: DayInput): string[] {
  const errors: string[] = [];
  if (!input || typeof input !== 'object') return ['Ungültige Eingabe.'];
  if (!Array.isArray(input.intervals)) errors.push('Arbeitsintervalle fehlen.');
  if (!['none', 'intervals', 'duration'].includes(input.breakMode)) errors.push('Ungültiger Pausenmodus.');
  if (typeof input.note !== 'string' || input.note.length > 2000) errors.push('Bemerkung ist zu lang (max. 2000 Zeichen).');
  if (errors.length) return errors;

  if (input.intervals.length > 10) errors.push('Maximal 10 Arbeitsintervalle pro Tag.');
  for (const [i, iv] of input.intervals.entries()) {
    if (!isValidHHMM(iv?.start) || !isValidHHMM(iv?.end)) {
      errors.push(`Intervall ${i + 1}: Uhrzeit im Format HH:MM angeben.`);
    } else if (iv.start === iv.end) {
      errors.push(`Intervall ${i + 1}: Beginn und Ende dürfen nicht gleich sein.`);
    }
  }
  if (errors.length) return errors;

  const placed = placeIntervals(input.intervals);
  if (placed.length) {
    const span = placed[placed.length - 1].end - placed[0].start;
    if (span > DAY) errors.push('Die Intervalle dürfen zusammen höchstens 24 Stunden umfassen.');
    for (let i = 1; i < placed.length; i++) {
      const wrapped = Math.floor(placed[i].start / DAY) > Math.floor(placed[i - 1].end / DAY) ||
        (placed[i].start >= DAY && placed[i - 1].end <= DAY);
      if (wrapped && placed[i].start - placed[i - 1].end > 360) {
        errors.push('Die Arbeitsintervalle müssen in chronologischer Reihenfolge angegeben werden.');
        break;
      }
    }
  }

  if (input.breakMode === 'duration') {
    if (!Number.isInteger(input.breakMinutes) || input.breakMinutes < 0) {
      errors.push('Pausendauer muss eine nicht-negative ganze Minutenanzahl sein.');
    } else {
      const total = placed.reduce((a, p) => a + p.end - p.start, 0);
      if (input.breakMinutes > total) errors.push('Pausendauer ist länger als die Arbeitszeit.');
    }
  }
  if (input.breakMode === 'intervals') {
    if (!Array.isArray(input.breaks)) errors.push('Pausen fehlen.');
    else {
      if (input.breaks.length > 10) errors.push('Maximal 10 Pausen pro Tag.');
      const placedBreaks: PlacedRange[] = [];
      for (const [i, br] of input.breaks.entries()) {
        if (!isValidHHMM(br?.start) || !isValidHHMM(br?.end) || br.start === br.end) {
          errors.push(`Pause ${i + 1}: gültigen Beginn und Ende angeben.`);
          continue;
        }
        const p = placeBreak(br, placed);
        if (!p) errors.push(`Pause ${i + 1} (${br.start}–${br.end}) liegt nicht innerhalb eines Arbeitsintervalls.`);
        else placedBreaks.push(p);
      }
      placedBreaks.sort((a, b) => a.start - b.start);
      for (let i = 1; i < placedBreaks.length; i++) {
        if (placedBreaks[i].start < placedBreaks[i - 1].end) errors.push('Pausen dürfen sich nicht überschneiden.');
      }
    }
  }

  if (input.absence !== null && input.absence !== undefined) {
    const a = input.absence;
    if (!ABSENCE_TYPES.includes(a.type)) errors.push('Ungültiger Abwesenheitstyp.');
    if (a.creditedMinutes !== null && (!Number.isInteger(a.creditedMinutes) || a.creditedMinutes < 0 || a.creditedMinutes > DAY)) {
      errors.push('Gutschrift muss zwischen 0 und 1440 Minuten liegen.');
    }
    if (typeof a.note !== 'string' || a.note.length > 500) errors.push('Abwesenheitsnotiz ist zu lang (max. 500 Zeichen).');
  }

  if (input.intervals.length === 0 && !input.absence && !input.note.trim()) {
    errors.push('Bitte Arbeitszeit, Abwesenheit oder Bemerkung erfassen.');
  }
  return errors;
}

function placeBreak(br: TimeRange, placed: PlacedRange[]): PlacedRange | null {
  const s0 = parseHHMM(br.start) % DAY;
  const e0 = parseHHMM(br.end);
  for (const iv of placed) {
    for (const shift of [0, DAY, 2 * DAY]) {
      const s = s0 + shift;
      let e = e0 + shift;
      while (e <= s) e += DAY;
      if (s >= iv.start && e <= iv.end) return { start: s, end: e };
    }
  }
  return null;
}

/** Sollzeit eines Datums gemäß Einstellungen */
export function targetForDate(date: ISODate, settings: UserSettings): number {
  if (settings.autoPublicHolidays && publicHolidayName(date)) return 0;
  return settings.weeklyTargetMinutes[weekdayOf(date)] ?? 0;
}

export function emptyComputation(target: number): DayComputation {
  return {
    presenceMinutes: 0, intervalMinutes: 0, breakMinutes: 0, netMinutes: 0, creditedMinutes: 0,
    actualMinutes: 0, targetMinutes: target, diffMinutes: 0, overtimeMinutes: 0, undertimeMinutes: 0,
    crossesMidnight: false,
  };
}

/** Berechnet einen Tag. input = null -> kein Eintrag (Differenz 0). */
/**
 * Standard-Gutschrift einer Abwesenheit. Ein Arztbesuch zählt in Österreich als bezahlte Dienstverhinderung wie
 * Arbeitszeit: gutgeschrieben wird die auf das Soll fehlende Zeit, Überstunden entstehen dadurch nicht.
 */
export function defaultCreditMinutes(type: AbsenceType, targetMinutes: number, netMinutes: number): number {
  if (type === 'comp_time') return 0;
  if (type === 'doctor') return Math.max(0, targetMinutes - netMinutes);
  return targetMinutes;
}

export function computeDay(input: DayInput | null, targetMinutes: number): DayComputation {
  if (!input) return emptyComputation(targetMinutes);
  const placed = placeIntervals(input.intervals ?? []);
  const intervalMinutes = placed.reduce((a, p) => a + (p.end - p.start), 0);
  const presenceMinutes = placed.length ? placed[placed.length - 1].end - placed[0].start : 0;
  const gapMinutes = presenceMinutes - intervalMinutes;
  let explicitBreak = 0;
  if (input.breakMode === 'duration') explicitBreak = Math.max(0, input.breakMinutes || 0);
  if (input.breakMode === 'intervals') {
    for (const br of input.breaks ?? []) {
      const p = placeBreak(br, placed);
      if (p) explicitBreak += p.end - p.start;
    }
  }
  explicitBreak = Math.min(explicitBreak, intervalMinutes);
  const netMinutes = intervalMinutes - explicitBreak;
  let creditedMinutes = 0;
  if (input.absence) {
    creditedMinutes = input.absence.creditedMinutes ?? defaultCreditMinutes(input.absence.type, targetMinutes, netMinutes);
  }
  const actualMinutes = netMinutes + creditedMinutes;
  const diffMinutes = actualMinutes - targetMinutes;
  return {
    presenceMinutes,
    intervalMinutes,
    breakMinutes: gapMinutes + explicitBreak,
    netMinutes,
    creditedMinutes,
    actualMinutes,
    targetMinutes,
    diffMinutes,
    overtimeMinutes: Math.max(0, diffMinutes),
    undertimeMinutes: Math.max(0, -diffMinutes),
    crossesMidnight: placed.length > 0 && placed[placed.length - 1].end > DAY,
  };
}

/**
 * Prüft, ob das Ende eines Eintrags (über Mitternacht) in den ersten Arbeitsbeginn
 * des Folgetags hineinragt. Liefert eine Fehlermeldung oder null.
 */
export function checkOverlapWithNextDay(day: DayInput, nextDay: DayInput | null): string | null {
  if (!nextDay || !day.intervals.length || !nextDay.intervals.length) return null;
  const placed = placeIntervals(day.intervals);
  const end = placed[placed.length - 1].end;
  if (end <= DAY) return null;
  const nextStart = placeIntervals(nextDay.intervals)[0].start + DAY;
  if (end > nextStart) return 'Der Eintrag überschneidet sich mit dem Arbeitsbeginn des Folgetags.';
  return null;
}

function statusFor(date: ISODate, today: ISODate, record: DayRecord | null, target: number): DayStatus {
  if (record) return !record.intervals.length && record.absence && record.absence.type !== 'doctor' ? 'absence' : 'recorded';
  if (date > today) return 'future';
  if (target <= 0) return 'free';
  return date === today ? 'open' : 'missing';
}

/** Erzeugt Tageszusammenfassungen für jeden Tag im Zeitraum. */
export function buildDaySummaries(
  from: ISODate, to: ISODate, records: DayRecord[], settings: UserSettings, today: ISODate,
): DaySummary[] {
  const byDate = new Map(records.map((r) => [r.date, r]));
  return eachDay(from, to).map((date) => {
    let record = byDate.get(date) ?? null;
    const target = targetForDate(date, settings);
    // Automatische Urlaubstage (z. B. 24.12./31.12.): ganzer Urlaubstag an Arbeitstagen ohne Eintrag
    let autoVacation = false;
    if (!record && target > 0 && (settings.autoVacationDays ?? []).includes(date.slice(5))) {
      record = {
        ...emptyDayInput(),
        date,
        updatedAt: '',
        absence: { type: 'vacation', creditedMinutes: null, note: '' },
      };
      autoVacation = true;
    }
    return {
      date,
      weekday: weekdayOf(date),
      publicHoliday: publicHolidayName(date),
      record,
      ...(autoVacation ? { autoVacation: true } : {}),
      calc: computeDay(record, target),
      status: statusFor(date, today, record, target),
    };
  });
}

/** Aktuelles Urlaubsjahr zum Stichtag, Beginn "MM-TT" (z. B. 03-18 → 18.3.–17.3.) */
export function vacationPeriod(today: ISODate, startMMDD: string): { start: ISODate; end: ISODate } {
  const [mm, dd] = (/^\d{2}-\d{2}$/.test(startMMDD) ? startMMDD : '01-01').split('-').map(Number);
  const at = (y: number) => toISODate(y, mm, Math.min(dd, daysInMonth(y, mm)));
  const y = parseISODate(today).y;
  const start = at(y) <= today ? at(y) : at(y - 1);
  const nextStart = at(parseISODate(start).y + 1);
  return { start, end: addDays(nextStart, -1) };
}

export function summarizePeriod(days: DaySummary[], today: ISODate): PeriodSummary {
  const absenceDays = Object.fromEntries(ABSENCE_TYPES.map((t) => [t, 0])) as Record<AbsenceType, number>;
  const s: PeriodSummary = {
    targetMinutes: 0, targetToDateMinutes: 0, actualMinutes: 0, diffMinutes: 0, overtimeMinutes: 0,
    undertimeMinutes: 0, recordedDays: 0, missingDays: 0, openWorkdays: 0, absenceDays,
  };
  for (const d of days) {
    s.targetMinutes += d.calc.targetMinutes;
    if (d.date <= today) s.targetToDateMinutes += d.calc.targetMinutes;
    if (d.record) {
      if (!d.autoVacation) s.recordedDays++;
      s.actualMinutes += d.calc.actualMinutes;
      s.diffMinutes += d.calc.diffMinutes;
      if (d.record.absence) s.absenceDays[d.record.absence.type]++;
    }
    if (d.status === 'missing') s.missingDays++;
    if ((d.status === 'open' || d.status === 'future') && d.calc.targetMinutes > 0) s.openWorkdays++;
  }
  s.overtimeMinutes = Math.max(0, s.diffMinutes);
  s.undertimeMinutes = Math.max(0, -s.diffMinutes);
  return s;
}

/** Überstundenkonto zum Stichtag (inkl.) */
export function computeBalance(records: DayRecord[], settings: UserSettings, upTo: ISODate): number {
  let bal = settings.balanceStartMinutes || 0;
  for (const r of records) {
    if (r.date > upTo) continue;
    if (settings.balanceStartDate && r.date < settings.balanceStartDate) continue;
    bal += computeDay(r, targetForDate(r.date, settings)).diffMinutes;
  }
  return bal;
}

/** Baut alle Dashboard-Kennzahlen aus den (entschlüsselten) Datensätzen eines Benutzers. */
export function buildDashboard(records: DayRecord[], settings: UserSettings, today: ISODate): DashboardData {
  const { y } = parseISODate(today);
  const yearDays = buildDaySummaries(toISODate(y, 1, 1), toISODate(y, 12, 31), records, settings, today);
  const byDate = new Map(yearDays.map((d) => [d.date, d]));
  const inRange = (from: ISODate, to: ISODate) =>
    buildDaySummaries(from, to, records, settings, today);

  const weekStart = startOfWeek(today);
  const week = summarizePeriod(inRange(weekStart, addDays(weekStart, 6)), today);
  const month = summarizePeriod(inRange(startOfMonth(today), endOfMonth(today)), today);
  const year = summarizePeriod(yearDays, today);

  const weeklyChart: ChartPoint[] = [];
  for (let i = 11; i >= 0; i--) {
    const ws = addDays(weekStart, -7 * i);
    const sum = summarizePeriod(inRange(ws, addDays(ws, 6)), today);
    const w = isoWeek(ws);
    weeklyChart.push({
      label: `KW ${w.week}`,
      key: `${w.year}-W${String(w.week).padStart(2, '0')}`,
      actualMinutes: sum.actualMinutes,
      targetMinutes: sum.targetMinutes,
    });
  }

  const monthlyChart: ChartPoint[] = [];
  for (let m = 1; m <= 12; m++) {
    const first = toISODate(y, m, 1);
    const days = yearDays.filter((d) => d.date >= first && d.date <= endOfMonth(first));
    const sum = summarizePeriod(days, today);
    monthlyChart.push({
      label: MONTH_SHORT_DE[m - 1],
      key: first.slice(0, 7),
      actualMinutes: sum.actualMinutes,
      targetMinutes: sum.targetMinutes,
    });
  }

  const balanceChart: BalancePoint[] = [];
  for (let i = 25; i >= 0; i--) {
    const we = addDays(weekStart, -7 * i + 6);
    const at = we > today ? today : we;
    balanceChart.push({ date: at, balanceMinutes: computeBalance(records, settings, at) });
  }

  const recent = records
    .filter((r) => r.date <= today)
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, 10)
    .map((r) => byDate.get(r.date) ?? buildDaySummaries(r.date, r.date, records, settings, today)[0]);

  const vp = vacationPeriod(today, settings.vacationYearStart);
  const vacDays = buildDaySummaries(vp.start, vp.end, records, settings, today).filter((d) => d.record?.absence?.type === 'vacation');
  const takenDays = vacDays.filter((d) => d.date <= today).length;
  const plannedDays = vacDays.length - takenDays;
  const entitlementDays = settings.vacationDaysPerYear;

  return {
    today: byDate.get(today)!,
    week,
    month,
    year,
    balanceMinutes: computeBalance(records, settings, today),
    vacation: { entitlementDays, takenDays, plannedDays, remainingDays: entitlementDays - takenDays - plannedDays, periodStart: vp.start, periodEnd: vp.end },
    missingDates: yearDays.filter((d) => d.status === 'missing').map((d) => d.date),
    recent,
    weeklyChart,
    monthlyChart,
    balanceChart,
  };
}

export function isWeekday(n: unknown): n is Weekday {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 7;
}

export { isValidISODate };
