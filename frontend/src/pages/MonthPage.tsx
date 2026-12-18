import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import { TableProperties } from 'lucide-react';
import {
  ABSENCE_LABELS, formatDateDE, formatMinutes, MONTH_NAMES_DE, summarizePeriod, WEEKDAY_SHORT_DE,
} from '@azb/shared';
import type { DaySummary } from '@azb/shared';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/ui/page-header';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TBody, TD, TFoot, TH, THead, TR } from '@/components/ui/table';
import { MonthNav } from '@/components/MonthNav';
import { useDays } from '@/hooks/useDays';
import { useFeatures } from '@/hooks/useFeatures';
import { useSettings } from '@/hooks/useSettings';
import { useMonthParam } from '@/hooks/useMonthParam';
import { errorMessage } from '@/lib/api';
import { cn, diffClass } from '@/lib/utils';

function intervalsText(d: DaySummary): string {
  const r = d.record;
  if (!r || !r.intervals.length) return '';
  return r.intervals.map((i) => `${i.start}–${i.end}`).join(', ');
}

export function MonthPage() {
  const { data: settings } = useSettings();
  const { effective: feat } = useFeatures();
  const m = useMonthParam(settings?.timezone);
  const { data, isPending, error } = useDays(m.from, m.to);
  const navigate = useNavigate();
  const sum = useMemo(() => (data ? summarizePeriod(data, m.today) : null), [data, m.today]);
  const totals = useMemo(() => {
    const t = { break: 0, net: 0, credit: 0 };
    for (const d of data ?? []) {
      if (!d.record) continue;
      t.break += d.calc.breakMinutes;
      t.net += d.calc.netMinutes;
      t.credit += d.calc.creditedMinutes;
    }
    return t;
  }, [data]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Monatsübersicht"
        description={`${MONTH_NAMES_DE[m.month - 1]} ${m.year}`}
        actions={<MonthNav year={m.year} month={m.month} onChange={m.setMonth} onPrev={m.prev} onNext={m.next} onToday={m.goToday} isCurrent={m.isCurrent} />}
      />
      {error && <Alert variant="danger" title="Monatsdaten konnten nicht geladen werden">{errorMessage(error)}</Alert>}

      <Card className="overflow-hidden">
        {isPending ? (
          <div className="space-y-2 p-4">{Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="h-8" />)}</div>
        ) : !data || data.length === 0 ? (
          <EmptyState icon={TableProperties} title="Keine Tage im Zeitraum" />
        ) : (
          <Table>
            <THead>
              <TR className="border-0">
                <TH>Datum</TH>
                <TH>Tag</TH>
                <TH>Arbeitszeiten</TH>
                <TH className="text-right">Pause</TH>
                <TH className="text-right">Netto</TH>
                <TH className="text-right">Soll</TH>
                {feat.overtime && <TH className="text-right">Differenz</TH>}
                <TH>Abwesenheit</TH>
                <TH className="min-w-48">Bemerkung</TH>
              </TR>
            </THead>
            <TBody>
              {data.map((d) => {
                const r = d.record;
                const weekend = d.weekday >= 6;
                const open = () => navigate(`/erfassen/${d.date}`);
                return (
                  <TR
                    key={d.date}
                    tabIndex={0}
                    role="link"
                    aria-label={`${formatDateDE(d.date)} bearbeiten`}
                    onClick={open}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        open();
                      }
                    }}
                    className={cn(
                      'cursor-pointer hover:bg-muted/70 focus-visible:bg-accent-softer focus-visible:outline-none',
                      (weekend || d.publicHoliday) && !r && 'bg-muted/40 text-muted-foreground',
                      d.date === m.today && 'bg-accent-softer',
                    )}
                  >
                    <TD className="whitespace-nowrap tabular-nums">
                      <span className={cn(d.date === m.today && 'font-semibold text-accent-text')}>{formatDateDE(d.date)}</span>
                    </TD>
                    <TD className="text-muted-foreground">{WEEKDAY_SHORT_DE[d.weekday]}</TD>
                    <TD className="whitespace-nowrap tabular-nums">
                      {intervalsText(d) || (d.status === 'missing' ? <Badge variant="danger">fehlt</Badge> : <span className="text-subtle-foreground">–</span>)}
                    </TD>
                    <TD className="text-right tabular-nums">{r && d.calc.breakMinutes ? formatMinutes(d.calc.breakMinutes) : ''}</TD>
                    <TD className="text-right font-medium tabular-nums">{r ? formatMinutes(d.calc.netMinutes) : ''}</TD>
                    <TD className="text-right tabular-nums text-muted-foreground">{d.calc.targetMinutes ? formatMinutes(d.calc.targetMinutes) : '–'}</TD>
                    {feat.overtime && (
                      <TD className={cn('text-right font-medium tabular-nums', r && diffClass(d.calc.diffMinutes))}>
                        {r ? formatMinutes(d.calc.diffMinutes, { sign: true }) : ''}
                      </TD>
                    )}
                    <TD className="whitespace-nowrap">
                      {r?.absence ? (
                        <Badge variant="info">
                          {ABSENCE_LABELS[r.absence.type]}
                          {d.calc.creditedMinutes > 0 && ` · ${formatMinutes(d.calc.creditedMinutes)}`}
                        </Badge>
                      ) : d.publicHoliday ? (
                        <span className="text-xs text-holiday">{d.publicHoliday}</span>
                      ) : null}
                    </TD>
                    <TD className="max-w-72 truncate text-muted-foreground" title={[r?.note, r?.absence?.note].filter(Boolean).join(' · ')}>
                      {[r?.note, r?.absence?.note].filter(Boolean).join(' · ')}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
            {sum && (
              <TFoot>
                <TR className="border-0">
                  <TD colSpan={3}>
                    Summe <span className="font-normal text-muted-foreground">({sum.recordedDays} erfasste Tage{sum.missingDays ? `, ${sum.missingDays} fehlend` : ''})</span>
                  </TD>
                  <TD className="text-right tabular-nums">{formatMinutes(totals.break)}</TD>
                  <TD className="text-right tabular-nums">{formatMinutes(totals.net)}</TD>
                  <TD className="text-right tabular-nums">{formatMinutes(sum.targetMinutes)}</TD>
                  {feat.overtime && <TD className={cn('text-right tabular-nums', diffClass(sum.diffMinutes))}>{formatMinutes(sum.diffMinutes, { sign: true })}</TD>}
                  <TD colSpan={2} className="text-xs font-normal text-muted-foreground">
                    Ist inkl. Gutschriften {formatMinutes(sum.actualMinutes)}
                    {totals.credit > 0 && ` (Gutschriften ${formatMinutes(totals.credit)})`}
                  </TD>
                </TR>
              </TFoot>
            )}
          </Table>
        )}
      </Card>
    </div>
  );
}

export default MonthPage;
