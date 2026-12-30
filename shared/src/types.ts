/**
 * Gemeinsame Datenmodelle für Backend und Frontend (API-Vertrag).
 *
 * Konventionen:
 *  - Datum in der API: ISO "YYYY-MM-DD" (Anzeige im UI: TT.MM.JJJJ)
 *  - Uhrzeit in der API: "HH:mm" (24h). "24:00" ist als Ende erlaubt.
 *  - Dauern: ganze Minuten (number), negative Werte = Minus
 *  - JSON-Felder: camelCase
 */

export type ISODate = string; // YYYY-MM-DD
export type HHMM = string; // HH:mm

/** admin = Systemadministrator, org_admin = verwaltet nur die Vorlagen des eigenen Unternehmens */
export type Role = 'admin' | 'org_admin' | 'user';
export const ROLE_LABELS: Record<Role, string> = { admin: 'Administrator', org_admin: 'Organisationsadmin', user: 'Benutzer' };
export type AuthSource = 'local' | 'ldap' | 'ad';
export type ThemeMode = 'light' | 'dark' | 'system';

/** ISO-Wochentag: 1 = Montag … 7 = Sonntag */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export const WEEKDAYS: Weekday[] = [1, 2, 3, 4, 5, 6, 7];

export type AbsenceType = 'vacation' | 'sick' | 'doctor' | 'holiday' | 'comp_time' | 'other';
export const ABSENCE_TYPES: AbsenceType[] = ['vacation', 'sick', 'doctor', 'holiday', 'comp_time', 'other'];

export interface TimeRange {
  start: HHMM;
  end: HHMM;
}

/**
 * Pausenerfassung:
 *  - 'none'      : Pausen ergeben sich nur aus Lücken zwischen den Arbeitsintervallen
 *                  (entspricht der bisherigen Excel-Logik: Beginn/Ende, Beginn/Ende)
 *  - 'intervals' : zusätzlich explizite Pausen (von–bis) innerhalb eines Arbeitsintervalls
 *  - 'duration'  : zusätzlich pauschale Pausendauer in Minuten
 */
export type BreakMode = 'none' | 'intervals' | 'duration';

export interface AbsenceInput {
  type: AbsenceType;
  /** Gutgeschriebene Minuten. null = Standard (siehe defaultCreditMinutes) */
  creditedMinutes: number | null;
  note: string;
}

/** Eingabe für einen Tag (PUT /api/days/:date) */
export interface DayInput {
  intervals: TimeRange[];
  breakMode: BreakMode;
  breaks: TimeRange[];
  breakMinutes: number;
  note: string;
  absence: AbsenceInput | null;
}

/** Gespeicherter Tag (entschlüsselt) */
export interface DayRecord extends DayInput {
  date: ISODate;
  updatedAt: string; // ISO-Zeitstempel
}

export interface DayComputation {
  /** Anwesenheit: erstes Beginn bis letztes Ende */
  presenceMinutes: number;
  /** Summe der Arbeitsintervalle (vor Abzug expliziter Pausen) */
  intervalMinutes: number;
  /** Gesamte Pausenzeit (Lücken + explizite Pausen) */
  breakMinutes: number;
  /** Nettoarbeitszeit */
  netMinutes: number;
  /** Gutschrift durch Abwesenheit */
  creditedMinutes: number;
  /** Ist = netto + Gutschrift */
  actualMinutes: number;
  /** Soll des Tages */
  targetMinutes: number;
  /** Ist − Soll (nur sinnvoll, wenn ein Eintrag existiert) */
  diffMinutes: number;
  overtimeMinutes: number;
  undertimeMinutes: number;
  crossesMidnight: boolean;
}

export type DayStatus =
  | 'recorded' // Arbeitszeit erfasst
  | 'absence' // nur Abwesenheit erfasst
  | 'missing' // vergangener Arbeitstag ohne Eintrag
  | 'open' // heute, noch kein Eintrag
  | 'future' // zukünftiger Tag ohne Eintrag
  | 'free'; // Soll 0 und kein Eintrag

export interface DaySummary {
  date: ISODate;
  weekday: Weekday;
  publicHoliday: string | null;
  record: DayRecord | null;
  /** true = Urlaubstag wurde automatisch gesetzt (kein gespeicherter Eintrag) */
  autoVacation?: boolean;
  calc: DayComputation;
  status: DayStatus;
}

export interface PeriodSummary {
  /** Soll aller Tage des Zeitraums */
  targetMinutes: number;
  /** Soll aller Tage bis einschließlich heute */
  targetToDateMinutes: number;
  /** Ist (netto + Gutschriften) aller erfassten Tage */
  actualMinutes: number;
  /** Summe Tagesdifferenzen erfasster Tage */
  diffMinutes: number;
  overtimeMinutes: number;
  undertimeMinutes: number;
  recordedDays: number;
  missingDays: number;
  /** Arbeitstage ab heute (inkl.) bis Ende des Zeitraums ohne Eintrag */
  openWorkdays: number;
  absenceDays: Record<AbsenceType, number>;
}

export interface UserSettings {
  accentColor: string; // #RRGGBB
  theme: ThemeMode;
  timezone: string; // IANA, Standard Europe/Vienna
  weeklyTargetMinutes: Record<Weekday, number>;
  defaultIntervals: Record<Weekday, TimeRange[]>;
  defaultBreakMinutes: number;
  /** Österreichische gesetzliche Feiertage automatisch mit Soll 0 */
  autoPublicHolidays: boolean;
  /** Ab diesem Datum zählt das Überstundenkonto (null = alle Einträge) */
  balanceStartDate: ISODate | null;
  /** Übertrag/Startsaldo in Minuten */
  balanceStartMinutes: number;
  vacationDaysPerYear: number;
  /** Beginn des Urlaubsjahres als "MM-TT" (z. B. Eintrittsdatum "03-18": Urlaubsjahr 18.3.–17.3.) */
  vacationYearStart: string;
  /** Tage "MM-TT", die an Arbeitstagen automatisch als ganzer Urlaubstag zählen (z. B. 24.12., 31.12.) */
  autoVacationDays: string[];
  /** Name für "DN:" im Excel-Export */
  employeeName: string;
  /** Zeitausgleich nutzen: null = Standard der Organisation */
  featureCompTime: boolean | null;
  /** Überstundenkonto/-anzeige nutzen: null = Standard der Organisation */
  featureOvertime: boolean | null;
  /** Einrichtungsassistent nach der ersten Anmeldung erledigt oder übersprungen */
  onboardingDone: boolean;
}

/** Optionale Funktionen (von der Organisation voreingestellt, vom Benutzer überschreibbar) */
export interface FeatureFlags {
  compTime: boolean;
  overtime: boolean;
}

export interface FeaturesInfo {
  /** Standard der Organisation (Administrator) */
  org: FeatureFlags;
  /** Für den angemeldeten Benutzer wirksam */
  effective: FeatureFlags;
}

export interface PublicUser {
  id: number;
  username: string;
  email: string;
  role: Role;
  authSource: AuthSource;
  /** Unternehmen des Benutzers; null = keinem zugeordnet */
  organizationId: number | null;
}

export interface Organization {
  id: number;
  name: string;
  userCount: number;
  templateCount: number;
}

export interface AuthStatus {
  setupRequired: boolean; // noch kein Benutzer -> erster wird Admin
  registrationEnabled: boolean;
  ldapEnabled: boolean;
  adEnabled: boolean;
}

export interface ChartPoint {
  label: string; // z. B. "KW 12" oder "Mär"
  key: string; // z. B. "2026-W12" oder "2026-03" oder ISODate
  actualMinutes: number;
  targetMinutes: number;
}

export interface BalancePoint {
  date: ISODate;
  balanceMinutes: number;
}

export interface VacationSummary {
  /** Urlaubsanspruch pro Urlaubsjahr (Einstellung) */
  entitlementDays: number;
  /** Urlaubstage bis einschließlich heute */
  takenDays: number;
  /** Urlaubstage nach heute (geplant) */
  plannedDays: number;
  /** Anspruch − genommen − geplant */
  remainingDays: number;
  /** Aktuelles Urlaubsjahr (ISO-Daten, inklusive) */
  periodStart: ISODate;
  periodEnd: ISODate;
}

export interface DashboardData {
  today: DaySummary;
  week: PeriodSummary;
  month: PeriodSummary;
  year: PeriodSummary;
  /** Überstundenkonto gesamt (Startsaldo + Differenzen ab balanceStartDate) */
  balanceMinutes: number;
  vacation: VacationSummary;
  missingDates: ISODate[]; // vergangene Arbeitstage ohne Eintrag (laufendes Jahr)
  recent: DaySummary[]; // letzte 10 erfasste Tage
  weeklyChart: ChartPoint[]; // letzte 12 Wochen
  monthlyChart: ChartPoint[]; // Monate des laufenden Jahres
  balanceChart: BalancePoint[]; // Kontostand je Wochenende, letzte 26 Wochen
}

export interface AdminUser extends PublicUser {
  active: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface SystemSettings {
  registrationEnabled: boolean;
}

export type LdapKind = 'ldap' | 'ad';
export type LdapSecurity = 'ldaps' | 'starttls';

export interface LdapConfig {
  enabled: boolean;
  host: string;
  port: number;
  security: LdapSecurity;
  /** Zertifikat prüfen (nur für Tests abschaltbar) */
  rejectUnauthorized: boolean;
  /** Optionales CA-Zertifikat (PEM) */
  caCert: string;
  baseDn: string;
  bindDn: string;
  userFilter: string; // z. B. (&(objectClass=person)(uid={{username}}))
  usernameAttribute: string; // uid | sAMAccountName
  emailAttribute: string; // mail
  groupFilter: string; // optional, z. B. memberOf=CN=Zeiterfassung,OU=...
  timeoutMs: number;
}

/** Antwort von GET /api/admin/ldap – Passwort wird nie zurückgegeben */
export interface LdapConfigView extends LdapConfig {
  hasBindPassword: boolean;
  updatedAt: string | null;
}

/** PUT /api/admin/ldap/:kind – bindPassword: undefined = unverändert, '' = löschen */
export interface LdapConfigInput extends LdapConfig {
  bindPassword?: string;
}

export interface LdapTestStep {
  name: string;
  ok: boolean;
  message: string;
}

export interface LdapTestResult {
  ok: boolean;
  steps: LdapTestStep[];
}

export interface AuditLogEntry {
  id: number;
  createdAt: string;
  actorUserId: number | null;
  actorUsername: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  ip: string | null;
  details: Record<string, unknown> | null;
}

export interface SystemInfo {
  appVersion: string;
  nodeVersion: string;
  pythonAvailable: boolean;
  dbVersion: string;
  uptimeSeconds: number;
  userCount: number;
  encryption: {
    algorithm: 'AES-256-GCM';
    activeMasterKeyId: string;
    previousMasterKeyIds: string[];
    userKeys: number;
    keysOnOldMaster: number;
  };
}

/** Ergebnis des Excel-Imports (Vorschau) */
export interface ImportPreview {
  days: Array<{ date: ISODate; input: DayInput; exists: boolean }>;
  warnings: string[];
}

export type ExportMode = 'month' | 'year' | 'range' | 'all';

/** Einheitliches Fehlerformat aller API-Antworten mit Status >= 400 */
export interface ApiError {
  error: {
    code: string; // z. B. VALIDATION_ERROR, UNAUTHORIZED, FORBIDDEN, NOT_FOUND, CONFLICT, RATE_LIMITED, CSRF_INVALID, INTERNAL
    message: string; // deutsch, für Anzeige geeignet
    details?: unknown;
  };
}
