import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import {
  ABSENCE_LABELS, addDays, formatDateDE, formatMinutes, MONTH_NAMES_DE, parseISODate, startOfWeek, summarizePeriod,
  WEEKDAY_NAMES_DE, WEEKDAY_SHORT_DE, WEEKDAYS, weekdayOf,
} from '@azb/shared';
import type { DaySummary } from '@azb/shared';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/ui/page-header';
import { MonthNav } from '@/components/MonthNav';
import { StatTile } from '@/components/StatTile';
import { useDays } from '@/hooks/useDays';
import { useFeatures } from '@/hooks/useFeatures';
import { useSettings } from '@/hooks/useSettings';
import { useMonthParam } from '@/hooks/useMonthParam';
import { errorMessage } from '@/lib/api';
import { calendarKind, KIND_CLASS, KIND_DOT, KIND_LABEL, type CalendarKind } from '@/lib/status';
import { cn, diffClass } from '@/lib/utils';

const LEGEND: CalendarKind[] = ['recorded', 'vacation', 'sick', 'holiday', 'comp_time', 'missing', 'weekend'];

export function CalendarPage() {
  const { data: settings } = useSettings();
  const { effective: feat } = useFeatures();
  const m = useMonthParam(settings?.timezone);
  const { data, isPending, error, isFetching } = useDays(m.from, m.to);
  const navigate = useNavigate();

  const sum = useMemo(() => (data ? summarizePeriod(data, m.today) : null), [data, m.today]);
  const gridStart = startOfWeek(m.from);
  const cells = useMemo(() => {
    const byDate = new Map((data ?? []).map((d) => [d.date, d]));
    const total = Math.ceil((weekdayOf(m.from) - 1 + parseISODate(m.to).d) / 7) * 7;
    return Array.from({ length: total }, (_, i) => {
      const date = addDays(gridStart, i);
      return { date, day: byDate.get(date) ?? null, inMonth: date >= m.from && date <= m.to };
    });
  }, [data, gridStart, m.from, m.to]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Kalender"
        description={`${MONTH_NAMES_DE[m.month - 1]} ${m.year}`}
        actions={<MonthNav year={m.year} month={m.month} onChange={m.setMonth} onPrev={m.prev} onNext={m.next} onToday={m.goToday} isCurrent={m.isCurrent} />}
      />

      {error && <Alert variant="danger" title="Kalender konnte nicht geladen werden">{errorMessage(error)}</Alert>}

      <section aria-label="Monatssummen" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {sum ? (
          <>
            <StatTile label="Ist" value={formatMinutes(sum.actualMinutes)} sub={`${sum.recordedDays} erfasste Tage`} />
            <StatTile label="Soll" value={formatMinutes(sum.targetMinutes)} sub={`bis heute ${formatMinutes(sum.targetToDateMinutes)}`} />
            {feat.overtime && <StatTile label="Differenz" value={formatMinutes(sum.diffMinutes, { sign: true })} tone={sum.diffMinutes > 0 ? 'success' : sum.diffMinutes < 0 ? 'danger' : 'default'} sub="Summe der erfassten Tage" />}
            <StatTile
              label="Abwesenheiten"
              value={sum.absenceDays.vacation + sum.absenceDays.sick + sum.absenceDays.holiday + sum.absenceDays.comp_time + sum.absenceDays.other}
              sub={`Urlaub ${sum.absenceDays.vacation} · Krank ${sum.absenceDays.sick} · fehlend ${sum.missingDays}`}
            />
          </>
        ) : (
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[6.5rem]" />)
        )}
      </section>

      <Card className={cn('overflow-hidden', isFetching && !isPending && 'opacity-80')}>
        <div className="grid grid-cols-7 border-b border-border bg-muted/60 text-center text-xs font-medium text-muted-foreground">
          {WEEKDAYS.map((w) => (
            <div key={w} className="py-2">
              <span className="hidden sm:inline">{WEEKDAY_NAMES_DE[w]}</span>
              <span className="sm:hidden">{WEEKDAY_SHORT_DE[w]}</span>
            </div>
          ))}
        </div>
        {isPending ? (
          <div className="grid grid-cols-7 gap-px p-px">
            {Array.from({ length: 35 }, (_, i) => <Skeleton key={i} className="h-24 rounded-none" />)}
          </div>
        ) : (
          <div className="grid grid-cols-7 gap-1.5 p-1.5 sm:gap-2 sm:p-2">
            {cells.map(({ date, day, inMonth }) =>
              inMonth && day ? (
                <DayCell key={date} day={day} isToday={date === m.today} onOpen={() => navigate(`/erfassen/${date}`)} />
              ) : (
                <div key={date} className="min-h-16 rounded-lg sm:min-h-24" aria-hidden />
              ),
            )}
          </div>
        )}
      </Card>

      <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground" aria-label="Legende">
        {LEGEND.filter((k) => k !== 'comp_time' || feat.compTime).map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5">
            <span className={cn('size-2.5 rounded-full', KIND_DOT[k])} aria-hidden /> {KIND_LABEL[k]}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-full ring-2 ring-accent" aria-hidden /> Heute
        </span>
      </div>
    </div>
  );
}

function DayCell({ day, isToday, onOpen }: { day: DaySummary; isToday: boolean; onOpen: () => void }) {
  const { effective: feat } = useFeatures();
  const kind = calendarKind(day);
  const r = day.record;
  const label = [
    `${WEEKDAY_NAMES_DE[day.weekday]}, ${formatDateDE(day.date)}`,
    KIND_LABEL[kind],
    day.publicHoliday,
    r ? `Ist ${formatMinutes(day.calc.actualMinutes)}${feat.overtime ? `, Differenz ${formatMinutes(day.calc.diffMinutes, { sign: true })}` : ''}` : null,
  ].filter(Boolean).join(' – ');
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      title={label}
      className={cn(
        'group flex min-h-16 flex-col rounded-lg border p-1.5 text-left transition-colors sm:min-h-24 sm:p-2',
        'hover:border-accent-border hover:shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        KIND_CLASS[kind],
        isToday && 'ring-2 ring-accent ring-offset-1 ring-offset-surface',
      )}
    >
      <div className="flex items-center justify-between gap-1">
        <span
          className={cn(
            'flex size-6 items-center justify-center rounded-md text-xs font-semibold tabular-nums',
            isToday ? 'bg-accent text-accent-fg' : kind === 'weekend' || kind === 'free' ? 'text-muted-foreground' : 'text-foreground',
          )}
        >
          {parseISODate(day.date).d}
        </span>
        {kind !== 'weekend' && kind !== 'future' && kind !== 'free' && (
          <span className={cn('size-2 rounded-full', KIND_DOT[kind])} aria-hidden />
        )}
      </div>
      <div className="mt-auto hidden space-y-0.5 text-[11px] leading-tight sm:block">
        {day.publicHoliday && <p className="truncate text-holiday">{day.publicHoliday}</p>}
        {r?.absence && <p className="truncate text-muted-foreground">{ABSENCE_LABELS[r.absence.type]}</p>}
        {r && (
          <p className="flex items-center justify-between gap-1 tabular-nums">
            <span className="font-medium text-foreground">{formatMinutes(day.calc.actualMinutes)}</span>
            {feat.overtime && <span className={diffClass(day.calc.diffMinutes)}>{formatMinutes(day.calc.diffMinutes, { sign: true })}</span>}
          </p>
        )}
        {kind === 'missing' && <p className="text-danger">fehlt</p>}
      </div>
      {r && feat.overtime && (
        <p className={cn('mt-auto text-[10px] tabular-nums sm:hidden', diffClass(day.calc.diffMinutes))}>
          {formatMinutes(day.calc.diffMinutes, { sign: true })}
        </p>
      )}
    </button>
  );
}

export default CalendarPage;
