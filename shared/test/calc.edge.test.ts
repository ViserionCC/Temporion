/**
 * Grenzfall-Tests für die zentrale Berechnungslogik (QA).
 *
 * Dokumentiertes Verhalten Sommerzeit (DST): Alle Berechnungen erfolgen in
 * WANDUHRZEIT ohne DST-Korrektur. Eine Nachtschicht 22:00–06:00 ergibt immer
 * 8:00 h – auch in der Nacht der Umstellung (real 7 h im März, 9 h im Oktober).
 * Kalenderfunktionen rechnen mit UTC-Mitternacht und verschieben keine Tage.
 */
import { describe, expect, it } from 'vitest';
import {
  addDays, buildDashboard, buildDaySummaries, checkOverlapWithNextDay, computeBalance, computeDay,
  DEFAULT_SETTINGS, diffDays, eachDay, emptyDayInput, endOfMonth, isoWeek, isValidISODate, mergeSettings,
  minutesToHHMM, parseDateDE, placeIntervals, publicHolidayName, summarizePeriod, targetForDate,
  todayInTimeZone, validateDayInput, weekdayOf,
} from '../src';
import type { DayInput, DayRecord, UserSettings } from '../src';

const day = (p: Partial<DayInput>): DayInput => ({ ...emptyDayInput(), ...p });
const rec = (date: string, p: Partial<DayInput>): DayRecord => ({ ...day(p), date, updatedAt: '' });
const iv = (start: string, end: string) => ({ start, end });

/** Mo–Fr je 8 h, Wochenende 0 */
const S40: UserSettings = mergeSettings({
  weeklyTargetMinutes: { 1: 480, 2: 480, 3: 480, 4: 480, 5: 480, 6: 0, 7: 0 },
  autoVacationDays: [],
});

describe('Uhrzeit-Grenzen', () => {
  it('24:00 als Ende zählt bis Mitternacht, kein Mitternachtsübergang', () => {
    const c = computeDay(day({ intervals: [iv('08:00', '24:00')] }), 480);
    expect(c.netMinutes).toBe(960);
    expect(c.crossesMidnight).toBe(false);
    expect(validateDayInput(day({ intervals: [iv('22:00', '24:00')] }))).toEqual([]);
  });

  it('24:00 als Beginn wird als 00:00 des Eintragsdatums interpretiert', () => {
    expect(placeIntervals([iv('24:00', '06:00')])).toEqual([{ start: 0, end: 360 }]);
  });

  it('23:59–00:01 = 2 Minuten über Mitternacht', () => {
    const c = computeDay(day({ intervals: [iv('23:59', '00:01')] }), 0);
    expect(c.netMinutes).toBe(2);
    expect(c.presenceMinutes).toBe(2);
    expect(c.crossesMidnight).toBe(true);
    expect(validateDayInput(day({ intervals: [iv('23:59', '00:01')] }))).toEqual([]);
  });

  it('genau 24 h: 00:00–24:00 gültig, 1440 min', () => {
    expect(validateDayInput(day({ intervals: [iv('00:00', '24:00')] }))).toEqual([]);
    expect(computeDay(day({ intervals: [iv('00:00', '24:00')] }), 0).netMinutes).toBe(1440);
  });

  it('genau 24 h über zwei Intervalle gültig, 24 h + 1 min ungültig', () => {
    const ok = day({ intervals: [iv('08:00', '20:00'), iv('20:00', '08:00')] });
    expect(validateDayInput(ok)).toEqual([]);
    expect(computeDay(ok, 0).netMinutes).toBe(1440);
    expect(computeDay(ok, 0).breakMinutes).toBe(0);
    const tooLong = day({ intervals: [iv('08:00', '20:00'), iv('20:00', '08:01')] });
    expect(validateDayInput(tooLong)).toContain('Die Intervalle dürfen zusammen höchstens 24 Stunden umfassen.');
  });

  it('Beginn = Ende (08:00–08:00) wird abgelehnt (keine implizite 24-h-Schicht)', () => {
    expect(validateDayInput(day({ intervals: [iv('08:00', '08:00')] }))[0]).toMatch(/nicht gleich/);
  });

  it('minutesToHHMM normalisiert 1440 und negative Werte', () => {
    expect(minutesToHHMM(1440)).toBe('00:00');
    expect(minutesToHHMM(1441)).toBe('00:01');
    expect(minutesToHHMM(-1)).toBe('23:59');
  });

  it('überlappende Intervalle am selben Tag werden abgelehnt', () => {
    expect(validateDayInput(day({ intervals: [iv('08:00', '12:00'), iv('11:00', '13:00')] })).length).toBeGreaterThan(0);
  });
});

describe('Pausen-Grenzfälle', () => {
  it('Pause genau am Intervallbeginn und -ende ist gültig', () => {
    const d = day({ intervals: [iv('08:00', '12:00')], breakMode: 'intervals', breaks: [iv('08:00', '08:30'), iv('11:30', '12:00')] });
    expect(validateDayInput(d)).toEqual([]);
    expect(computeDay(d, 0).netMinutes).toBe(180);
  });

  it('Pause eine Minute außerhalb des Intervalls ist ungültig', () => {
    const d = day({ intervals: [iv('08:00', '12:00')], breakMode: 'intervals', breaks: [iv('11:30', '12:01')] });
    expect(validateDayInput(d)).toHaveLength(1);
  });

  it('Pause in der Lücke zwischen zwei Intervallen ist ungültig (Lücke ist bereits Pause)', () => {
    const d = day({ intervals: [iv('08:00', '12:00'), iv('13:00', '17:00')], breakMode: 'intervals', breaks: [iv('12:00', '13:00')] });
    expect(validateDayInput(d)).toHaveLength(1);
  });

  it('Pause mit Ende 24:00 in Intervall bis 24:00', () => {
    const d = day({ intervals: [iv('20:00', '24:00')], breakMode: 'intervals', breaks: [iv('23:30', '24:00')] });
    expect(validateDayInput(d)).toEqual([]);
    expect(computeDay(d, 0).netMinutes).toBe(210);
  });

  it('Pause nach Mitternacht in Nachtschicht', () => {
    const d = day({ intervals: [iv('22:00', '06:00')], breakMode: 'intervals', breaks: [iv('02:00', '02:30')] });
    expect(validateDayInput(d)).toEqual([]);
    expect(computeDay(d, 0).netMinutes).toBe(450);
  });

  it('mehrere Pausen werden summiert, angrenzende Pausen sind erlaubt', () => {
    const d = day({
      intervals: [iv('08:00', '17:00')], breakMode: 'intervals',
      breaks: [iv('10:00', '10:15'), iv('10:15', '10:30'), iv('12:00', '12:30')],
    });
    expect(validateDayInput(d)).toEqual([]);
    const c = computeDay(d, 480);
    expect(c.netMinutes).toBe(480);
    expect(c.breakMinutes).toBe(60);
    expect(c.diffMinutes).toBe(0);
  });

  it('mehrere Pausen über mehrere Intervalle verteilt + Lücke', () => {
    const d = day({
      intervals: [iv('07:00', '12:00'), iv('12:30', '16:00')], breakMode: 'intervals',
      breaks: [iv('09:00', '09:10'), iv('14:00', '14:20')],
    });
    const c = computeDay(d, 0);
    expect(c.intervalMinutes).toBe(510);
    expect(c.breakMinutes).toBe(30 + 30);
    expect(c.netMinutes).toBe(480);
  });

  it('überschneidende Pausen werden abgelehnt', () => {
    const d = day({ intervals: [iv('08:00', '17:00')], breakMode: 'intervals', breaks: [iv('12:00', '12:30'), iv('12:15', '12:45')] });
    expect(validateDayInput(d)).toContain('Pausen dürfen sich nicht überschneiden.');
  });

  it('Pausendauer = Arbeitszeit ist gültig und ergibt netto 0', () => {
    const d = day({ intervals: [iv('08:00', '09:00')], breakMode: 'duration', breakMinutes: 60 });
    expect(validateDayInput(d)).toEqual([]);
    const c = computeDay(d, 480);
    expect(c.netMinutes).toBe(0);
    expect(c.diffMinutes).toBe(-480);
    expect(c.undertimeMinutes).toBe(480);
  });

  it('explizite Pause = gesamtes Intervall ergibt netto 0', () => {
    const d = day({ intervals: [iv('08:00', '12:00')], breakMode: 'intervals', breaks: [iv('08:00', '12:00')] });
    expect(validateDayInput(d)).toEqual([]);
    expect(computeDay(d, 0).netMinutes).toBe(0);
  });

  it('negative bzw. nicht ganzzahlige Pausendauer wird abgelehnt', () => {
    expect(validateDayInput(day({ intervals: [iv('08:00', '12:00')], breakMode: 'duration', breakMinutes: -5 }))).toHaveLength(1);
    expect(validateDayInput(day({ intervals: [iv('08:00', '12:00')], breakMode: 'duration', breakMinutes: 7.5 }))).toHaveLength(1);
  });

  it('Pausendauer > 0 ohne Arbeitsintervalle (z. B. Urlaubstag mit Standardpause) wird abgelehnt', () => {
    // Hinweis für Frontend: bei reinen Abwesenheitstagen breakMode 'none' bzw. breakMinutes 0 senden.
    const d = day({ breakMode: 'duration', breakMinutes: 30, absence: { type: 'vacation', creditedMinutes: null, note: '' } });
    expect(validateDayInput(d)).toEqual(['Pausendauer ist länger als die Arbeitszeit.']);
  });
});

describe('Abwesenheit & Gutschrift', () => {
  it('Gutschrift 0 wird respektiert (nicht durch Soll ersetzt)', () => {
    const d = day({ absence: { type: 'vacation', creditedMinutes: 0, note: '' } });
    expect(validateDayInput(d)).toEqual([]);
    const c = computeDay(d, 480);
    expect(c.creditedMinutes).toBe(0);
    expect(c.diffMinutes).toBe(-480);
  });

  it('Gutschrift außerhalb 0..1440 wird abgelehnt', () => {
    expect(validateDayInput(day({ absence: { type: 'sick', creditedMinutes: 1441, note: '' } }))).toHaveLength(1);
    expect(validateDayInput(day({ absence: { type: 'sick', creditedMinutes: -1, note: '' } }))).toHaveLength(1);
  });

  it('Zeitausgleich mit expliziter Gutschrift', () => {
    expect(computeDay(day({ absence: { type: 'comp_time', creditedMinutes: 120, note: '' } }), 480).diffMinutes).toBe(-360);
  });

  it('Halber Urlaubstag: Arbeit + Teilgutschrift', () => {
    const c = computeDay(day({ intervals: [iv('08:00', '12:00')], absence: { type: 'vacation', creditedMinutes: 240, note: '' } }), 480);
    expect(c.actualMinutes).toBe(480);
    expect(c.diffMinutes).toBe(0);
  });

  it('Arztbesuch: schreibt die auf das Soll fehlende Zeit gut, ohne Überstunden', () => {
    const doctor = { type: 'doctor' as const, creditedMinutes: null, note: '' };
    expect(computeDay(day({ absence: doctor }), 480)).toMatchObject({ creditedMinutes: 480, diffMinutes: 0 });
    expect(computeDay(day({ intervals: [iv('08:00', '12:00')], absence: doctor }), 480)).toMatchObject({ creditedMinutes: 240, diffMinutes: 0 });
    expect(computeDay(day({ intervals: [iv('08:00', '17:00')], absence: doctor }), 480)).toMatchObject({ creditedMinutes: 0, diffMinutes: 60 });
    expect(computeDay(day({ absence: doctor }), 0).actualMinutes).toBe(0);
    expect(computeDay(day({ intervals: [iv('08:00', '12:00')], absence: { ...doctor, creditedMinutes: 90 } }), 480).diffMinutes).toBe(-150);
    const [d] = buildDaySummaries('2026-03-02', '2026-03-02', [rec('2026-03-02', { absence: doctor })], S40, '2026-03-10');
    expect(d.status).toBe('recorded');
  });

  it('Eintrag nur mit Bemerkung zählt als erfasst mit Ist 0 (Differenz = −Soll)', () => {
    // Dokumentiertes Verhalten (siehe QA-Bericht, Hinweis H-2)
    const days = buildDaySummaries('2026-03-02', '2026-03-02', [rec('2026-03-02', { note: 'Arzt' })], S40, '2026-03-10');
    expect(days[0].status).toBe('recorded');
    expect(days[0].calc.diffMinutes).toBe(-480);
  });
});

describe('Feiertage', () => {
  it('Feiertag am Wochenende: Soll 0, kein Ersatzruhetag', () => {
    expect(weekdayOf('2026-08-15')).toBe(6);
    expect(publicHolidayName('2026-08-15')).toBe('Mariä Himmelfahrt');
    expect(weekdayOf('2026-11-01')).toBe(7);
    expect(publicHolidayName('2026-11-01')).toBe('Allerheiligen');
    const satWork = mergeSettings({ weeklyTargetMinutes: { ...S40.weeklyTargetMinutes, 6: 240 } });
    expect(targetForDate('2026-08-15', satWork)).toBe(0);
    expect(targetForDate('2026-08-15', { ...satWork, autoPublicHolidays: false })).toBe(240);
    // Nachbartage unverändert
    expect(targetForDate('2026-08-14', satWork)).toBe(480);
    expect(targetForDate('2026-08-17', satWork)).toBe(480);
  });

  it('Feiertag am Wochenende ohne Eintrag = free, Arbeit = volle Überstunden', () => {
    const days = buildDaySummaries('2026-08-15', '2026-08-15', [], S40, '2026-08-20');
    expect(days[0].status).toBe('free');
    expect(days[0].publicHoliday).toBe('Mariä Himmelfahrt');
    const worked = buildDaySummaries('2026-08-15', '2026-08-15', [rec('2026-08-15', { intervals: [iv('08:00', '12:00')] })], S40, '2026-08-20');
    expect(worked[0].calc.diffMinutes).toBe(240);
  });

  it('Abwesenheit "Feiertag" an automatischem Feiertag schreibt 0 gut (Soll ist bereits 0)', () => {
    const c = computeDay(day({ absence: { type: 'holiday', creditedMinutes: null, note: '' } }), targetForDate('2026-12-08', S40));
    expect(c.creditedMinutes).toBe(0);
    expect(c.diffMinutes).toBe(0);
  });
});

describe('Nachtschicht über Monats-/Jahreswechsel', () => {
  const jan31 = rec('2026-01-31', { intervals: [iv('22:00', '06:00')] }); // Samstag, Soll 0
  const dec31 = rec('2026-12-31', { intervals: [iv('22:00', '06:00')] }); // Donnerstag

  it('Eintrag gehört vollständig zum Datum des Arbeitsbeginns (Monatswechsel)', () => {
    const jan = summarizePeriod(buildDaySummaries('2026-01-01', '2026-01-31', [jan31], S40, '2026-02-15'), '2026-02-15');
    const feb = summarizePeriod(buildDaySummaries('2026-02-01', '2026-02-28', [jan31], S40, '2026-02-15'), '2026-02-15');
    expect(jan.actualMinutes).toBe(480);
    expect(jan.diffMinutes).toBe(480);
    expect(feb.actualMinutes).toBe(0);
    expect(feb.recordedDays).toBe(0);
  });

  it('Eintrag gehört vollständig zum alten Jahr (Jahreswechsel)', () => {
    const y26 = summarizePeriod(buildDaySummaries('2026-12-01', '2026-12-31', [dec31], S40, '2027-01-10'), '2027-01-10');
    const y27 = summarizePeriod(buildDaySummaries('2027-01-01', '2027-01-31', [dec31], S40, '2027-01-10'), '2027-01-10');
    expect(y26.actualMinutes).toBe(480);
    expect(y27.actualMinutes).toBe(0);
    expect(computeBalance([dec31], S40, '2026-12-31')).toBe(0);
    expect(computeBalance([dec31], S40, '2026-12-30')).toBe(0);
  });

  it('Überschneidung mit Folgetag über Monats-/Jahresgrenze', () => {
    expect(checkOverlapWithNextDay(jan31, day({ intervals: [iv('05:00', '07:00')] }))).not.toBeNull();
    expect(checkOverlapWithNextDay(dec31, day({ intervals: [iv('06:00', '10:00')] }))).toBeNull(); // Ende = Beginn ist ok
    expect(checkOverlapWithNextDay(dec31, day({ intervals: [iv('05:59', '10:00')] }))).not.toBeNull();
  });

  it('Kalenderfunktionen über Jahresgrenze', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(eachDay('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(publicHolidayName('2027-01-01')).toBe('Neujahr');
  });
});

describe('ISO-Kalenderwoche 53', () => {
  it('2026 hat 53 Wochen', () => {
    expect(isoWeek('2026-12-28')).toEqual({ year: 2026, week: 53 });
    expect(isoWeek('2026-12-31')).toEqual({ year: 2026, week: 53 });
    expect(isoWeek('2027-01-03')).toEqual({ year: 2026, week: 53 });
    expect(isoWeek('2027-01-04')).toEqual({ year: 2027, week: 1 });
  });

  it('weitere Jahreswechsel (2020/21, 2024/25)', () => {
    expect(isoWeek('2021-01-01')).toEqual({ year: 2020, week: 53 });
    expect(isoWeek('2024-12-30')).toEqual({ year: 2025, week: 1 });
    expect(isoWeek('2025-12-29')).toEqual({ year: 2026, week: 1 });
  });

  it('Dashboard-Wochenchart enthält KW 53 mit korrektem Schlüssel', () => {
    const d = buildDashboard([rec('2026-12-29', { intervals: [iv('08:00', '12:00')] })], S40, '2027-01-05');
    const w53 = d.weeklyChart.find((p) => p.key === '2026-W53');
    expect(w53).toBeDefined();
    expect(w53!.label).toBe('KW 53');
    expect(w53!.actualMinutes).toBe(240);
    expect(d.weeklyChart[d.weeklyChart.length - 1].key).toBe('2027-W01');
  });
});

describe('Schaltjahr', () => {
  it('29.02. gültig nur in Schaltjahren', () => {
    expect(isValidISODate('2028-02-29')).toBe(true);
    expect(isValidISODate('2000-02-29')).toBe(true);
    expect(isValidISODate('2026-02-29')).toBe(false);
    expect(isValidISODate('2100-02-29')).toBe(false);
    expect(parseDateDE('29.02.2028')).toBe('2028-02-29');
    expect(parseDateDE('29.02.2026')).toBeNull();
  });

  it('Februar 2028 hat 29 Tage inkl. Soll', () => {
    expect(endOfMonth('2028-02-10')).toBe('2028-02-29');
    const days = buildDaySummaries('2028-02-01', '2028-02-29', [], S40, '2028-01-01');
    expect(days).toHaveLength(29);
    expect(weekdayOf('2028-02-29')).toBe(2);
    expect(summarizePeriod(days, '2028-01-01').targetMinutes).toBe(21 * 480);
  });

  it('Nachtschicht 28.02.→29.02. und 29.02.→01.03.', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2028-02-29', 1)).toBe('2028-03-01');
    const r = rec('2028-02-29', { intervals: [iv('22:00', '06:00')] });
    const mar = summarizePeriod(buildDaySummaries('2028-03-01', '2028-03-31', [r], S40, '2028-04-01'), '2028-04-01');
    expect(mar.recordedDays).toBe(0);
    expect(computeBalance([r], S40, '2028-02-29')).toBe(0);
  });
});

describe('Sommerzeitumstellung (Wanduhrzeit, keine DST-Korrektur)', () => {
  it('Kalenderrechnung über die Umstellungstage verschiebt keine Tage', () => {
    expect(weekdayOf('2026-03-29')).toBe(7); // letzter Sonntag im März
    expect(weekdayOf('2026-10-25')).toBe(7); // letzter Sonntag im Oktober
    expect(addDays('2026-03-28', 1)).toBe('2026-03-29');
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30');
    expect(addDays('2026-10-25', 1)).toBe('2026-10-26');
    expect(diffDays('2026-03-28', '2026-03-30')).toBe(2);
    expect(eachDay('2026-10-24', '2026-10-26')).toHaveLength(3);
  });

  it('Nachtschicht in der März-Umstellungsnacht zählt 8 h Wanduhrzeit (real 7 h)', () => {
    const c = computeDay(day({ intervals: [iv('22:00', '06:00')] }), 0);
    expect(c.netMinutes).toBe(480);
    // Intervall über 02:00–03:00 (Stunde existiert in dieser Nacht nicht) wird trotzdem gezählt
    expect(computeDay(day({ intervals: [iv('01:30', '03:30')] }), 0).netMinutes).toBe(120);
  });

  it('Nachtschicht in der Oktober-Umstellungsnacht zählt 8 h Wanduhrzeit (real 9 h)', () => {
    const days = buildDaySummaries('2026-10-24', '2026-10-24', [rec('2026-10-24', { intervals: [iv('22:00', '06:00')] })], S40, '2026-10-30');
    expect(days[0].calc.netMinutes).toBe(480);
  });

  it('todayInTimeZone um die Umstellung (Europe/Vienna)', () => {
    expect(todayInTimeZone('Europe/Vienna', new Date('2026-03-28T22:59:00Z'))).toBe('2026-03-28'); // 23:59 MEZ
    expect(todayInTimeZone('Europe/Vienna', new Date('2026-03-28T23:00:00Z'))).toBe('2026-03-29'); // 00:00 MEZ
    expect(todayInTimeZone('Europe/Vienna', new Date('2026-10-24T21:59:00Z'))).toBe('2026-10-24'); // 23:59 MESZ
    expect(todayInTimeZone('Europe/Vienna', new Date('2026-10-24T22:00:00Z'))).toBe('2026-10-25'); // 00:00 MESZ
  });
});

describe('Monatssummen mit fehlenden Tagen', () => {
  const records = [
    rec('2026-03-02', { intervals: [iv('08:00', '16:00')] }), // 480 → 0
    rec('2026-03-03', { intervals: [iv('08:00', '17:00')] }), // 540 → +60
    rec('2026-03-04', { absence: { type: 'vacation', creditedMinutes: null, note: '' } }), // 480 → 0
    rec('2026-03-10', { intervals: [iv('22:00', '06:00')] }), // 480 → 0
  ];

  it('März 2026 Stichtag 15.03. (Sonntag)', () => {
    const days = buildDaySummaries('2026-03-01', '2026-03-31', records, S40, '2026-03-15');
    expect(days).toHaveLength(31);
    const s = summarizePeriod(days, '2026-03-15');
    expect(s.targetMinutes).toBe(22 * 480);
    expect(s.targetToDateMinutes).toBe(10 * 480);
    expect(s.actualMinutes).toBe(1980);
    expect(s.diffMinutes).toBe(60);
    expect(s.overtimeMinutes).toBe(60);
    expect(s.undertimeMinutes).toBe(0);
    expect(s.recordedDays).toBe(4);
    expect(s.missingDays).toBe(6);
    expect(s.openWorkdays).toBe(12);
    expect(s.absenceDays.vacation).toBe(1);
    expect(days.filter((d) => d.status === 'missing').map((d) => d.date)).toEqual([
      '2026-03-05', '2026-03-06', '2026-03-09', '2026-03-11', '2026-03-12', '2026-03-13',
    ]);
  });

  it('fehlende Tage fließen nicht in Differenz/Konto ein', () => {
    expect(computeBalance(records, S40, '2026-03-31')).toBe(60);
  });

  it('leerer Monat', () => {
    const s = summarizePeriod(buildDaySummaries('2026-03-01', '2026-03-31', [], S40, '2026-04-01'), '2026-04-01');
    expect(s.actualMinutes).toBe(0);
    expect(s.diffMinutes).toBe(0);
    expect(s.missingDays).toBe(22);
    expect(s.openWorkdays).toBe(0);
  });

  it('Zeitraum from > to ergibt leere Liste', () => {
    expect(buildDaySummaries('2026-03-31', '2026-03-01', [], S40, '2026-04-01')).toEqual([]);
  });
});

describe('buildDashboard mit leerer Datenbasis', () => {
  const d = buildDashboard([], DEFAULT_SETTINGS, '2026-03-27');

  it('Grundwerte', () => {
    expect(d.balanceMinutes).toBe(0);
    expect(d.recent).toEqual([]);
    expect(d.today.date).toBe('2026-03-27');
    expect(d.today.record).toBeNull();
    expect(d.today.status).toBe('open');
    expect(d.weeklyChart).toHaveLength(12);
    expect(d.monthlyChart).toHaveLength(12);
    expect(d.balanceChart).toHaveLength(26);
    expect(d.weeklyChart.every((p) => p.actualMinutes === 0)).toBe(true);
    expect(d.balanceChart.every((p) => p.balanceMinutes === 0)).toBe(true);
    expect(d.balanceChart[25].date).toBe('2026-03-27'); // letzter Punkt wird auf heute gekappt
  });

  it('Woche / Monat exakt', () => {
    expect(d.week.targetMinutes).toBe(2310);
    expect(d.week.missingDays).toBe(4);
    expect(d.week.openWorkdays).toBe(1);
    expect(d.month.targetToDateMinutes).toBe(9240);
    expect(d.month.targetMinutes).toBe(10260);
    expect(d.month.missingDays).toBe(19);
    expect(d.month.openWorkdays).toBe(3);
    expect(d.month.actualMinutes).toBe(0);
  });

  it('fehlende Tage im Jahr (ohne Feiertage 01.01. und 06.01.)', () => {
    expect(d.missingDates).toHaveLength(59);
    expect(d.missingDates).not.toContain('2026-01-01');
    expect(d.missingDates).not.toContain('2026-01-06');
    expect(d.missingDates[0]).toBe('2026-01-02');
    expect(d.missingDates[d.missingDates.length - 1]).toBe('2026-03-26');
  });

  it('leeres Dashboard am Feiertag mit Startsaldo', () => {
    const e = buildDashboard([], { ...DEFAULT_SETTINGS, balanceStartMinutes: 120 }, '2026-01-01');
    expect(e.today.status).toBe('free');
    expect(e.missingDates).toEqual([]);
    expect(e.balanceMinutes).toBe(120);
    expect(e.balanceChart.every((p) => p.balanceMinutes === 120)).toBe(true);
  });
});

describe('computeBalance mit Startdatum', () => {
  const records = [
    rec('2026-03-04', { intervals: [iv('08:00', '18:00')] }), // +120
    rec('2026-03-02', { intervals: [iv('08:00', '17:00')] }), // +60
    rec('2026-03-03', { intervals: [iv('08:00', '15:30')] }), // −30
  ];
  const base = { ...S40, balanceStartMinutes: 100 };

  it('Startdatum inklusive, frühere Einträge ausgeschlossen (unsortierte Eingabe)', () => {
    expect(computeBalance(records, { ...base, balanceStartDate: '2026-03-03' }, '2026-03-31')).toBe(190);
  });
  it('Stichtag inklusive', () => {
    expect(computeBalance(records, { ...base, balanceStartDate: '2026-03-03' }, '2026-03-03')).toBe(70);
  });
  it('Startdatum nach allen Einträgen → nur Startsaldo', () => {
    expect(computeBalance(records, { ...base, balanceStartDate: '2026-04-01' }, '2026-12-31')).toBe(100);
  });
  it('Stichtag vor Startdatum → nur Startsaldo', () => {
    expect(computeBalance(records, { ...base, balanceStartDate: '2026-03-03' }, '2026-03-01')).toBe(100);
  });
  it('Startdatum ohne Eintrag am Tag selbst', () => {
    expect(computeBalance(records, { ...base, balanceStartDate: '2026-03-01' }, '2026-03-31')).toBe(250);
  });
  it('negativer Startsaldo, keine Einträge', () => {
    expect(computeBalance([], { ...S40, balanceStartMinutes: -45, balanceStartDate: '2026-01-01' }, '2026-03-31')).toBe(-45);
  });
  it('Feiertag im Konto: Arbeit am Feiertag = volle Überstunden', () => {
    expect(computeBalance([rec('2026-12-08', { intervals: [iv('08:00', '10:00')] })], S40, '2026-12-31')).toBe(120);
  });
});

describe('mergeSettings', () => {
  it('ergänzt fehlende Wochentage', () => {
    const s = mergeSettings({ weeklyTargetMinutes: { 1: 100 } as UserSettings['weeklyTargetMinutes'] });
    expect(s.weeklyTargetMinutes[1]).toBe(100);
    expect(s.weeklyTargetMinutes[2]).toBe(480);
  });

  // Fehler F-1 (QA-Bericht): explizit undefined gesetzte Schlüssel überschreiben die Standardwerte.
  it('explizit undefined überschreibt Standardwerte nicht', () => {
    const s = mergeSettings({ accentColor: undefined } as unknown as Partial<UserSettings>);
    expect(s.accentColor).toBe(DEFAULT_SETTINGS.accentColor);
  });
});
