import { describe, expect, it } from 'vitest';
import {
  buildDashboard, buildDaySummaries, checkOverlapWithNextDay, computeBalance, computeDay, DEFAULT_SETTINGS,
  easterSunday, emptyDayInput, formatDateDE, formatMinutes, isoWeek, mergeSettings, parseDateDE,
  publicHolidayName, summarizePeriod, targetForDate, vacationPeriod, todayInTimeZone, validateDayInput, weekdayOf,
} from '../src';
import type { DayInput, DayRecord } from '../src';

const day = (p: Partial<DayInput>): DayInput => ({ ...emptyDayInput(), ...p });

describe('computeDay', () => {
  it('zwei Blöcke wie in der Excel-Vorlage (Lücke = Pause)', () => {
    const c = computeDay(day({ intervals: [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '18:00' }] }), 540);
    expect(c.presenceMinutes).toBe(600);
    expect(c.breakMinutes).toBe(60);
    expect(c.netMinutes).toBe(540);
    expect(c.diffMinutes).toBe(0);
  });

  it('pauschale Pause wird abgezogen', () => {
    const c = computeDay(day({ intervals: [{ start: '08:00', end: '17:00' }], breakMode: 'duration', breakMinutes: 30 }), 480);
    expect(c.netMinutes).toBe(510);
    expect(c.breakMinutes).toBe(30);
    expect(c.overtimeMinutes).toBe(30);
  });

  it('explizite Pause von–bis', () => {
    const c = computeDay(day({ intervals: [{ start: '08:00', end: '17:00' }], breakMode: 'intervals', breaks: [{ start: '12:00', end: '12:45' }] }), 480);
    expect(c.netMinutes).toBe(495);
    expect(c.breakMinutes).toBe(45);
  });

  it('Nachtschicht über Mitternacht', () => {
    const c = computeDay(day({ intervals: [{ start: '22:00', end: '06:00' }], breakMode: 'duration', breakMinutes: 30 }), 480);
    expect(c.netMinutes).toBe(450);
    expect(c.crossesMidnight).toBe(true);
    expect(c.undertimeMinutes).toBe(30);
  });

  it('mehrere Intervalle über Mitternacht', () => {
    const c = computeDay(day({ intervals: [{ start: '20:00', end: '23:30' }, { start: '00:00', end: '04:00' }] }), 0);
    expect(c.netMinutes).toBe(450);
    expect(c.breakMinutes).toBe(30);
    expect(c.presenceMinutes).toBe(480);
  });

  it('Pause über Mitternacht innerhalb einer Nachtschicht', () => {
    const c = computeDay(day({ intervals: [{ start: '22:00', end: '06:00' }], breakMode: 'intervals', breaks: [{ start: '23:45', end: '00:15' }] }), 0);
    expect(c.netMinutes).toBe(450);
  });

  it('Urlaub schreibt Soll gut, Zeitausgleich nicht', () => {
    expect(computeDay(day({ absence: { type: 'vacation', creditedMinutes: null, note: '' } }), 330).diffMinutes).toBe(0);
    expect(computeDay(day({ absence: { type: 'comp_time', creditedMinutes: null, note: '' } }), 480).diffMinutes).toBe(-480);
    expect(computeDay(day({ absence: { type: 'sick', creditedMinutes: 240, note: '' } }), 480).diffMinutes).toBe(-240);
  });

  it('Arbeit an Feiertag zählt als Überstunden', () => {
    const c = computeDay(day({ intervals: [{ start: '08:00', end: '10:00' }], absence: { type: 'holiday', creditedMinutes: null, note: '' } }), 480);
    expect(c.diffMinutes).toBe(120);
  });

  it('kein Eintrag -> Differenz 0', () => {
    expect(computeDay(null, 480).diffMinutes).toBe(0);
  });
});

describe('validateDayInput', () => {
  it('akzeptiert gültige Eingabe', () => {
    expect(validateDayInput(day({ intervals: [{ start: '08:00', end: '12:00' }] }))).toEqual([]);
  });
  it('lehnt ungültige Zeiten ab', () => {
    expect(validateDayInput(day({ intervals: [{ start: '8:00', end: '12:00' }] })).length).toBeGreaterThan(0);
    expect(validateDayInput(day({ intervals: [{ start: '25:00', end: '12:00' }] })).length).toBeGreaterThan(0);
  });
  it('lehnt nicht-chronologische Intervalle (>24 h) ab', () => {
    expect(validateDayInput(day({ intervals: [{ start: '13:00', end: '17:00' }, { start: '08:00', end: '12:00' }] })).length).toBeGreaterThan(0);
  });
  it('lehnt Pause außerhalb der Arbeitszeit ab', () => {
    expect(validateDayInput(day({ intervals: [{ start: '08:00', end: '12:00' }], breakMode: 'intervals', breaks: [{ start: '12:30', end: '13:00' }] })).length).toBe(1);
  });
  it('lehnt überlange Pausendauer ab', () => {
    expect(validateDayInput(day({ intervals: [{ start: '08:00', end: '09:00' }], breakMode: 'duration', breakMinutes: 90 })).length).toBe(1);
  });
  it('lehnt leeren Tag ab', () => {
    expect(validateDayInput(emptyDayInput()).length).toBe(1);
  });
  it('erkennt Überschneidung mit Folgetag', () => {
    const a = day({ intervals: [{ start: '22:00', end: '07:00' }] });
    const b = day({ intervals: [{ start: '06:00', end: '10:00' }] });
    expect(checkOverlapWithNextDay(a, b)).not.toBeNull();
    expect(checkOverlapWithNextDay(a, day({ intervals: [{ start: '08:00', end: '10:00' }] }))).toBeNull();
  });
});

describe('Datum & Feiertage', () => {
  it('Ostern', () => {
    expect(easterSunday(2025)).toBe('2025-04-20');
    expect(easterSunday(2026)).toBe('2026-04-05');
  });
  it('Feiertage AT', () => {
    expect(publicHolidayName('2026-10-26')).toBe('Nationalfeiertag');
    expect(publicHolidayName('2026-04-06')).toBe('Ostermontag');
    expect(publicHolidayName('2026-06-04')).toBe('Fronleichnam');
    expect(publicHolidayName('2026-03-27')).toBeNull();
  });
  it('Wochentag & KW', () => {
    expect(weekdayOf('2026-03-27')).toBe(5);
    expect(isoWeek('2026-01-01')).toEqual({ year: 2026, week: 1 });
    expect(isoWeek('2027-01-01')).toEqual({ year: 2026, week: 53 });
  });
  it('Formatierung', () => {
    expect(formatDateDE('2026-03-07')).toBe('07.03.2026');
    expect(parseDateDE('7.3.2026')).toBe('2026-03-07');
    expect(parseDateDE('31.02.2026')).toBeNull();
    expect(formatMinutes(-65)).toBe('−1:05');
    expect(formatMinutes(90, { sign: true })).toBe('+1:30');
  });
  it('Zeitzone Wien', () => {
    expect(todayInTimeZone('Europe/Vienna', new Date('2026-06-30T22:30:00Z'))).toBe('2026-07-01');
  });
});

describe('Zusammenfassungen', () => {
  const s = mergeSettings({});
  const rec = (date: string, p: Partial<DayInput>): DayRecord => ({ ...day(p), date, updatedAt: '' });
  const records = [
    rec('2026-03-23', { intervals: [{ start: '08:00', end: '12:00' }, { start: '12:30', end: '17:30' }] }), // Mo 9:00 -> 0
    rec('2026-03-24', { intervals: [{ start: '08:00', end: '12:00' }, { start: '12:30', end: '16:30' }] }), // Di 8:00 -> 0
    rec('2026-03-27', { absence: { type: 'vacation', creditedMinutes: null, note: '' } }), // Fr Urlaub
    rec('2026-03-25', { intervals: [{ start: '08:00', end: '17:00' }] }), // Mi 9h -> +60
  ];
  it('Wochensumme und Soll', () => {
    const days = buildDaySummaries('2026-03-23', '2026-03-29', records, s, '2026-03-29');
    const sum = summarizePeriod(days, '2026-03-29');
    expect(sum.targetMinutes).toBe(38.5 * 60);
    expect(sum.diffMinutes).toBe(60);
    expect(sum.missingDays).toBe(1); // Do fehlt
    expect(sum.absenceDays.vacation).toBe(1);
  });
  it('Feiertag automatisch Soll 0', () => {
    expect(targetForDate('2026-04-06', s)).toBe(0);
    expect(targetForDate('2026-04-06', { ...s, autoPublicHolidays: false })).toBe(540);
  });
  it('Überstundenkonto mit Startsaldo', () => {
    expect(computeBalance(records, { ...s, balanceStartMinutes: 988 }, '2026-03-31')).toBe(1048);
    expect(computeBalance(records, { ...s, balanceStartDate: '2026-03-26' }, '2026-03-31')).toBe(0);
  });
  it('Dashboard baut ohne Fehler', () => {
    const d = buildDashboard(records, DEFAULT_SETTINGS, '2026-03-27');
    expect(d.weeklyChart).toHaveLength(12);
    expect(d.monthlyChart).toHaveLength(12);
    expect(d.recent[0].date).toBe('2026-03-27');
    expect(d.balanceMinutes).toBe(60);
  });
  it('Urlaubsstand: genommen, geplant, übrig', () => {
    const vac = { absence: { type: 'vacation' as const, creditedMinutes: null, note: '' } };
    const recs = [rec('2026-03-02', vac), rec('2026-03-03', vac), rec('2026-03-16', vac)];
    const d = buildDashboard(recs, { ...DEFAULT_SETTINGS, vacationDaysPerYear: 25 }, '2026-03-10');
    expect(d.vacation).toEqual({
      // 2 eingetragene + 24.12./31.12.2025 automatisch
      entitlementDays: 25, takenDays: 4, plannedDays: 1, remainingDays: 20, periodStart: '2025-03-18', periodEnd: '2026-03-17',
    });
  });
  it('Urlaubsjahr beginnt am Eintrittsdatum (18.3.)', () => {
    expect(vacationPeriod('2026-03-17', '03-18')).toEqual({ start: '2025-03-18', end: '2026-03-17' });
    expect(vacationPeriod('2026-03-18', '03-18')).toEqual({ start: '2026-03-18', end: '2027-03-17' });
    expect(vacationPeriod('2026-12-14', '03-18')).toEqual({ start: '2026-03-18', end: '2027-03-17' });
    expect(vacationPeriod('2026-12-14', '01-01')).toEqual({ start: '2026-01-01', end: '2026-12-31' });
  });
  it('24.12. und 31.12. zählen automatisch als ganze Urlaubstage', () => {
    const s = { ...DEFAULT_SETTINGS, vacationDaysPerYear: 24 };
    const d = buildDashboard([], s, '2026-12-14');
    // 24.12.2026 (Do) und 31.12.2026 (Do) sind Arbeitstage -> geplant
    expect(d.vacation).toMatchObject({ takenDays: 0, plannedDays: 2, remainingDays: 22, periodStart: '2026-03-18' });
    const days = buildDaySummaries('2026-12-24', '2026-12-26', [], s, '2026-12-30');
    expect(days[0].autoVacation).toBe(true);
    expect(days[0].status).toBe('absence');
    expect(days[0].calc.diffMinutes).toBe(0); // keine Minusstunden
    expect(days[2].autoVacation).toBeUndefined(); // 26.12. ist Feiertag, kein Auto-Urlaub
    // nach dem Jahreswechsel: genommen
    expect(buildDashboard([], s, '2027-01-05').vacation).toMatchObject({ takenDays: 2, plannedDays: 0, remainingDays: 22 });
    // Wochenende: kein Urlaubstag
    expect(buildDaySummaries('2028-12-24', '2028-12-24', [], s, '2028-12-30')[0].autoVacation).toBeUndefined(); // Sonntag
  });
});
