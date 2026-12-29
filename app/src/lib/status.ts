import { ABSENCE_LABELS } from '@azb/shared';
import type { DayStatus, DaySummary } from '@azb/shared';

export const STATUS_BADGE: Record<DayStatus, { label: string; variant: 'accent' | 'info' | 'danger' | 'warning' | 'neutral' }> = {
  recorded: { label: 'Erfasst', variant: 'accent' },
  absence: { label: 'Abwesenheit', variant: 'info' },
  missing: { label: 'Fehlt', variant: 'danger' },
  open: { label: 'Offen', variant: 'warning' },
  future: { label: 'Zukünftig', variant: 'neutral' },
  free: { label: 'Frei', variant: 'neutral' },
};

export type CalendarKind = 'recorded' | 'vacation' | 'sick' | 'holiday' | 'comp_time' | 'other' | 'missing' | 'open' | 'weekend' | 'future' | 'free';

/** Darstellungskategorie eines Tages im Kalender */
export function calendarKind(d: DaySummary): CalendarKind {
  const abs = d.record?.absence?.type;
  if (abs) return abs === 'doctor' ? 'recorded' : abs; // Arztbesuch zählt wie Arbeitszeit
  if (d.record) return 'recorded';
  if (d.publicHoliday) return 'holiday';
  if (d.status === 'missing') return 'missing';
  if (d.status === 'open') return 'open';
  if (d.weekday >= 6) return 'weekend';
  if (d.status === 'future') return 'future';
  return 'free';
}

export const KIND_LABEL: Record<CalendarKind, string> = {
  recorded: 'Erfasst',
  vacation: ABSENCE_LABELS.vacation,
  sick: ABSENCE_LABELS.sick,
  holiday: 'Feiertag',
  comp_time: ABSENCE_LABELS.comp_time,
  other: 'Sonstige',
  missing: 'Fehlend',
  open: 'Heute offen',
  weekend: 'Wochenende',
  future: 'Zukünftig',
  free: 'Frei',
};

/** Tailwind-Klassen je Kategorie (gedämpfte Flächen, Akzent für erfasste Tage) */
export const KIND_CLASS: Record<CalendarKind, string> = {
  recorded: 'bg-accent-softer border-accent-border/60',
  vacation: 'bg-[color-mix(in_oklab,var(--vacation)_10%,var(--surface))] border-[color-mix(in_oklab,var(--vacation)_30%,var(--border))]',
  sick: 'bg-[color-mix(in_oklab,var(--sick)_10%,var(--surface))] border-[color-mix(in_oklab,var(--sick)_30%,var(--border))]',
  holiday: 'bg-[color-mix(in_oklab,var(--holiday)_9%,var(--surface))] border-[color-mix(in_oklab,var(--holiday)_28%,var(--border))]',
  comp_time: 'bg-info-soft border-[color-mix(in_oklab,var(--info)_25%,var(--border))]',
  other: 'bg-muted border-border',
  missing: 'bg-danger-soft border-[color-mix(in_oklab,var(--danger)_30%,var(--border))]',
  open: 'bg-warning-soft border-[color-mix(in_oklab,var(--warning)_30%,var(--border))]',
  weekend: 'bg-muted/60 border-border',
  future: 'bg-surface border-border',
  free: 'bg-muted/40 border-border',
};

export const KIND_DOT: Record<CalendarKind, string> = {
  recorded: 'bg-accent',
  vacation: 'bg-vacation',
  sick: 'bg-sick',
  holiday: 'bg-holiday',
  comp_time: 'bg-info',
  other: 'bg-muted-foreground',
  missing: 'bg-danger',
  open: 'bg-warning',
  weekend: 'bg-border-strong',
  future: 'bg-border',
  free: 'bg-border-strong',
};
