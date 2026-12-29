/** Gemeinsame zod-Schemas für Request-Validierung (deutsche Fehlermeldungen). */
import { z } from 'zod';
import { ABSENCE_TYPES, HEX_COLOR_RE, isValidHHMM, isValidISODate } from '@azb/shared';

// Deutsche Standardmeldungen für alle zod-Fehler
z.config(z.locales.de());

/** "MM-TT" (z. B. 03-18) */
const mmdd = z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Datum als MM-TT angeben.').refine((v) => {
  const [m, d] = v.split('-').map(Number);
  return d <= new Date(Date.UTC(2024, m, 0)).getUTCDate(); // 2024 = Schaltjahr
}, { message: 'Ungültiges Datum.' });

export const isoDate = z.string().refine((s) => isValidISODate(s), { message: 'Ungültiges Datum (erwartet JJJJ-MM-TT).' });
export const hhmm = z.string().refine((s) => isValidHHMM(s), { message: 'Ungültige Uhrzeit (erwartet HH:MM).' });

export const dateParam = z.object({ date: isoDate });

export const timeRange = z.object({ start: hhmm, end: hhmm }).strict();

export const absenceSchema = z
  .object({
    type: z.enum(ABSENCE_TYPES as [string, ...string[]], { message: 'Ungültiger Abwesenheitstyp.' }),
    creditedMinutes: z.number().int().min(0).max(1440).nullable().default(null),
    note: z.string().max(500, 'Abwesenheitsnotiz ist zu lang (max. 500 Zeichen).').default(''),
  })
  .strict();

export const dayInputSchema = z
  .object({
    intervals: z.array(timeRange).max(10, 'Maximal 10 Arbeitsintervalle pro Tag.').default([]),
    breakMode: z.enum(['none', 'intervals', 'duration'], { message: 'Ungültiger Pausenmodus.' }).default('none'),
    breaks: z.array(timeRange).max(10, 'Maximal 10 Pausen pro Tag.').default([]),
    breakMinutes: z.number().int().min(0).max(1440).default(0),
    note: z.string().max(2000, 'Bemerkung ist zu lang (max. 2000 Zeichen).').default(''),
    absence: absenceSchema.nullable().default(null),
  })
  .strict();

/** Benannte IANA-Zonen inkl. Aliasse (z. B. Europe/Kiev) – dieselbe Regel wie im Browser; reine Offsets („+01:00“) nicht. */
export function isValidTimeZone(tz: string): boolean {
  if (!/^[A-Za-z]/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const weekdayKeys = ['1', '2', '3', '4', '5', '6', '7'] as const;
const minutesOfDay = z.number().int('Ganze Minuten angeben.').min(0, 'Mindestens 0 Minuten.').max(1440, 'Höchstens 1440 Minuten.');

const weeklyTargetSchema = z
  .record(z.string(), minutesOfDay)
  .refine((r) => Object.keys(r).every((k) => (weekdayKeys as readonly string[]).includes(k)), {
    message: 'Wochentage müssen als 1 (Montag) bis 7 (Sonntag) angegeben werden.',
  });

const defaultIntervalsSchema = z
  .record(z.string(), z.array(timeRange).max(10, 'Maximal 10 Intervalle pro Tag.'))
  .refine((r) => Object.keys(r).every((k) => (weekdayKeys as readonly string[]).includes(k)), {
    message: 'Wochentage müssen als 1 (Montag) bis 7 (Sonntag) angegeben werden.',
  });

export const settingsPatchSchema = z
  .object({
    accentColor: z.string().regex(HEX_COLOR_RE, 'Farbe muss als HEX-Wert (#RRGGBB) angegeben werden.'),
    theme: z.enum(['light', 'dark', 'system'], { message: 'Ungültiges Farbschema.' }),
    timezone: z.string().max(64).refine(isValidTimeZone, { message: 'Ungültige Zeitzone.' }),
    weeklyTargetMinutes: weeklyTargetSchema,
    defaultIntervals: defaultIntervalsSchema,
    defaultBreakMinutes: minutesOfDay,
    autoPublicHolidays: z.boolean(),
    balanceStartDate: isoDate.nullable(),
    balanceStartMinutes: z.number().int('Ganze Minuten angeben.').min(-1_000_000).max(1_000_000),
    vacationYearStart: mmdd,
    autoVacationDays: z.array(mmdd).max(10, 'Höchstens 10 automatische Urlaubstage.'),
    vacationDaysPerYear: z.number().min(0, 'Mindestens 0 Tage.').max(366, 'Höchstens 366 Tage.'),
    employeeName: z.string().max(100, 'Name ist zu lang (max. 100 Zeichen).'),
    featureCompTime: z.boolean().nullable(),
    featureOvertime: z.boolean().nullable(),
    onboardingDone: z.boolean(),
  })
  .partial()
  .strict();

export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'Benutzername muss mindestens 3 Zeichen lang sein.')
  .max(64, 'Benutzername darf höchstens 64 Zeichen lang sein.')
  .regex(/^[A-Za-z0-9._-]+$/, 'Benutzername darf nur Buchstaben, Ziffern, Punkt, Binde- und Unterstrich enthalten.');

export const emailSchema = z
  .string()
  .trim()
  .max(254, 'E-Mail-Adresse ist zu lang.')
  .email('Ungültige E-Mail-Adresse.');

export const passwordField = z.string().min(1, 'Passwort fehlt.').max(1024, 'Passwort ist zu lang.');

export const idParam = z.object({ id: z.coerce.number().int().positive('Ungültige ID.') });
