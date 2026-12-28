import type { DayInput, UserSettings } from './types';

/**
 * Standardwerte – abgeleitet aus der bisherigen Aufzeichnung:
 * Mo 8–12 + 13–18 (9:00), Di–Do 8–12 + 13–17 (8:00), Fr 8–12 + 12:30–14 (5:30) = 38,5 h/Woche
 */
/** Standardname der Anwendung (der Administrator kann ihn unter Erscheinungsbild ändern). */
export const DEFAULT_APP_NAME = 'Temporion';

export const DEFAULT_SETTINGS: UserSettings = {
  accentColor: '#dc2626', // shadcn-Theme „Red“
  theme: 'system',
  timezone: 'Europe/Vienna',
  weeklyTargetMinutes: { 1: 540, 2: 480, 3: 480, 4: 480, 5: 330, 6: 0, 7: 0 },
  defaultIntervals: {
    1: [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '18:00' }],
    2: [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '17:00' }],
    3: [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '17:00' }],
    4: [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '17:00' }],
    5: [{ start: '08:00', end: '12:00' }, { start: '12:30', end: '14:00' }],
    6: [],
    7: [],
  },
  defaultBreakMinutes: 30,
  autoPublicHolidays: true,
  balanceStartDate: null,
  balanceStartMinutes: 0,
  vacationDaysPerYear: 24,
  vacationYearStart: '03-18',
  autoVacationDays: ['12-24', '12-31'],
  employeeName: '',
  featureCompTime: null,
  featureOvertime: null,
  onboardingDone: false,
};

export const ACCENT_PRESETS: Array<{ name: string; value: string }> = [
  { name: 'Rot', value: '#dc2626' },
  { name: 'Indigo', value: '#4f46e5' },
  { name: 'Blau', value: '#2563eb' },
  { name: 'Violett', value: '#7c3aed' },
  { name: 'Grün', value: '#16a34a' },
  { name: 'Türkis', value: '#0d9488' },
  { name: 'Orange', value: '#ea580c' },
  { name: 'Rose', value: '#e11d48' },
  { name: 'Graphit', value: '#475569' },
];

export const ABSENCE_LABELS = {
  vacation: 'Urlaub',
  sick: 'Krankenstand',
  doctor: 'Arztbesuch',
  holiday: 'Feiertag',
  comp_time: 'Zeitausgleich',
  other: 'Sonstige Abwesenheit',
} as const;

export function emptyDayInput(): DayInput {
  return { intervals: [], breakMode: 'none', breaks: [], breakMinutes: 0, note: '', absence: null };
}

/** Führt gespeicherte (evtl. ältere/teilweise) Einstellungen mit den Standards zusammen. */
export function mergeSettings(partial: Partial<UserSettings> | null | undefined): UserSettings {
  const p = Object.fromEntries(Object.entries(partial ?? {}).filter(([, v]) => v !== undefined)) as Partial<UserSettings>;
  return {
    ...DEFAULT_SETTINGS,
    ...p,
    weeklyTargetMinutes: { ...DEFAULT_SETTINGS.weeklyTargetMinutes, ...(p.weeklyTargetMinutes ?? {}) },
    defaultIntervals: { ...DEFAULT_SETTINGS.defaultIntervals, ...(p.defaultIntervals ?? {}) },
  };
}

/** Wirksame Funktionen: Entscheidung des Benutzers (falls gesetzt) sonst Standard der Organisation. */
export function resolveFeatures(
  org: { compTime: boolean; overtime: boolean },
  s: Pick<UserSettings, 'featureCompTime' | 'featureOvertime'>,
): { compTime: boolean; overtime: boolean } {
  return { compTime: s.featureCompTime ?? org.compTime, overtime: s.featureOvertime ?? org.overtime };
}

export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
