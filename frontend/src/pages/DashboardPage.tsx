import { Link, useLocation } from 'react-router';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis,
} from 'recharts';
import {
  CalendarCheck2, CalendarClock, CalendarX2, ChevronRight, Clock, Hourglass, Palmtree, PiggyBank, Plus, TrendingDown, TrendingUp,
} from 'lucide-react';
import {
  ABSENCE_LABELS, formatDateDE, formatMinutes, WEEKDAY_SHORT_DE, weekdayOf,
} from '@azb/shared';
import type { BalancePoint, ChartPoint, DaySummary, PeriodSummary } from '@azb/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { PageSkeleton } from '@/components/ui/skeleton';
import { StatTile } from '@/components/StatTile';
import { useFeatures } from '@/hooks/useFeatures';
import { useDashboard } from '@/hooks/useDashboard';
import { useAuth } from '@/providers/AuthProvider';
import { useTheme } from '@/providers/ThemeProvider';
import { errorMessage } from '@/lib/api';
import { cn, diffClass } from '@/lib/utils';

const fmtDays = (n: number) => n.toLocaleString('de-AT', { maximumFractionDigits: 1 });

function diffTone(min: number): 'success' | 'danger' | 'default' {
  return min > 0 ? 'success' : min < 0 ? 'danger' : 'default';
}

function PeriodTile({ label, period, icon }: { label: string; period: PeriodSummary; icon: typeof Clock }) {
  const { effective } = useFeatures();
  return (
    <StatTile
      label={label}
      icon={icon}
      value={formatMinutes(period.actualMinutes)}
      sub={
        <span className="tabular-nums">
          Soll bisher {formatMinutes(period.targetToDateMinutes)} von {formatMinutes(period.targetMinutes)}
          {effective.overtime && <> · <span className={cn('font-medium', diffClass(period.diffMinutes))}>{formatMinutes(period.diffMinutes, { sign: true })}</span></>}
        </span>
      }
    />
  );
}

export function DashboardPage() {
  const { user } = useAuth();
  const { data, isPending, error, refetch } = useDashboard();
  const { effective: feat } = useFeatures();
  const location = useLocation();
  const forbidden = (location.state as { forbidden?: boolean } | null)?.forbidden;

  if (isPending) return <PageSkeleton />;
  if (error || !data) {
    return (
      <Alert variant="danger" title="Dashboard konnte nicht geladen werden">
        {errorMessage(error)}{' '}
        <button type="button" className="font-medium underline" onClick={() => void refetch()}>Erneut versuchen</button>
      </Alert>
    );
  }

  const t = data.today;
  const hasAnyData = data.recent.length > 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Hallo, ${user?.username ?? ''}`}
        description={`Heute ist ${WEEKDAY_SHORT_DE[weekdayOf(t.date)]}, ${formatDateDE(t.date)}${t.publicHoliday ? ` – ${t.publicHoliday}` : ''}.`}
        actions={
          <Button asChild>
            <Link to={`/erfassen/${t.date}`}><Plus /> {t.record ? 'Heute bearbeiten' : 'Heute erfassen'}</Link>
          </Button>
        }
      />

      {forbidden && <Alert variant="warning">Für den Administrationsbereich fehlt Ihnen die Berechtigung.</Alert>}

      <section aria-label="Kennzahlen" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Heute"
          icon={Clock}
          value={formatMinutes(t.calc.actualMinutes)}
          sub={
            <span className="tabular-nums">
              Soll {formatMinutes(t.calc.targetMinutes)}
              {feat.overtime && t.record && <> · <span className={cn('font-medium', diffClass(t.calc.diffMinutes))}>{formatMinutes(t.calc.diffMinutes, { sign: true })}</span></>}
              {!t.record && t.calc.targetMinutes > 0 && ' · noch nicht erfasst'}
            </span>
          }
        />
        <PeriodTile label="Diese Woche" period={data.week} icon={CalendarClock} />
        <PeriodTile label="Dieser Monat" period={data.month} icon={CalendarCheck2} />
        <PeriodTile label="Dieses Jahr" period={data.year} icon={CalendarCheck2} />
      </section>

      <section aria-label="Salden" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {feat.overtime && <StatTile
          label="Überstundenkonto"
          icon={PiggyBank}
          value={formatMinutes(data.balanceMinutes, { sign: true })}
          tone={diffTone(data.balanceMinutes)}
          sub="Startsaldo + alle Differenzen"
        />}
        {feat.overtime && <StatTile label="Überstunden (Jahr)" icon={TrendingUp} value={formatMinutes(data.year.overtimeMinutes)} tone={data.year.overtimeMinutes ? 'success' : 'default'} sub={`Ist ${formatMinutes(data.year.actualMinutes)} · Soll bisher ${formatMinutes(data.year.targetToDateMinutes)}`} />}
        {feat.overtime && <StatTile label="Minusstunden (Jahr)" icon={TrendingDown} value={formatMinutes(data.year.undertimeMinutes)} tone={data.year.undertimeMinutes ? 'danger' : 'default'} sub={`${data.year.recordedDays} erfasste Tage`} />}
        <StatTile
          label="Urlaub übrig"
          icon={Palmtree}
          value={`${fmtDays(data.vacation.remainingDays)} Tage`}
          tone={data.vacation.remainingDays < 0 ? 'danger' : 'default'}
          sub={`Anspruch ${fmtDays(data.vacation.entitlementDays)} · genommen ${fmtDays(data.vacation.takenDays)} · geplant ${fmtDays(data.vacation.plannedDays)} · Urlaubsjahr ${formatDateDE(data.vacation.periodStart)}–${formatDateDE(data.vacation.periodEnd)}`}
        />
        <StatTile
          label="Offen / fehlend"
          icon={Hourglass}
          value={<>{data.month.openWorkdays} <span className="text-base font-normal text-muted-foreground">/</span> <span className={data.missingDates.length ? 'text-danger' : ''}>{data.missingDates.length}</span></>}
          sub="Offene Arbeitstage im Monat / fehlende Einträge im Jahr"
        />
      </section>

      <section className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader title="Arbeitsstunden pro Woche" description="Ist vs. Soll, letzte 12 Wochen" />
          <CardContent className="pt-2">
            {hasAnyData ? <HoursChart data={data.weeklyChart} /> : <NoChartData />}
          </CardContent>
        </Card>
        <Card>
          <CardHeader title="Arbeitsstunden pro Monat" description={`Ist vs. Soll, ${t.date.slice(0, 4)}`} />
          <CardContent className="pt-2">
            {hasAnyData ? <HoursChart data={data.monthlyChart} /> : <NoChartData />}
          </CardContent>
        </Card>
      </section>

      {feat.overtime && <Card>
        <CardHeader title="Entwicklung Überstundenkonto" description="Kontostand jeweils zum Wochenende, letzte 26 Wochen" />
        <CardContent className="pt-2">
          {hasAnyData ? <BalanceChart data={data.balanceChart} /> : <NoChartData />}
        </CardContent>
      </Card>}

      <section className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader
            title="Fehlende Einträge"
            description="Vergangene Arbeitstage ohne Eintrag im laufenden Jahr"
            actions={data.missingDates.length > 0 ? <Badge variant="danger">{data.missingDates.length}</Badge> : undefined}
          />
          <CardContent className="pt-3">
            {data.missingDates.length === 0 ? (
              <EmptyState icon={CalendarCheck2} title="Alles erfasst" description="Für alle vergangenen Arbeitstage liegt ein Eintrag vor." className="py-6" />
            ) : (
              <ul className="divide-y divide-border">
                {[...data.missingDates].reverse().slice(0, 12).map((d) => (
                  <li key={d}>
                    <Link
                      to={`/erfassen/${d}`}
                      className="flex items-center justify-between gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="flex items-center gap-2">
                        <CalendarX2 className="size-4 text-danger" aria-hidden />
                        <span className="tabular-nums">{WEEKDAY_SHORT_DE[weekdayOf(d)]}, {formatDateDE(d)}</span>
                      </span>
                      <span className="flex items-center gap-1 text-[13px] font-medium text-accent-text">Erfassen <ChevronRight className="size-4" /></span>
                    </Link>
                  </li>
                ))}
                {data.missingDates.length > 12 && (
                  <li className="px-2 pt-2 text-xs text-muted-foreground">
                    … und {data.missingDates.length - 12} weitere. <Link to="/kalender" className="font-medium text-accent-text hover:underline">Im Kalender ansehen</Link>
                  </li>
                )}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader title="Letzte Einträge" actions={<Button variant="ghost" size="sm" asChild><Link to="/monat">Monatsübersicht</Link></Button>} />
          <CardContent className="pt-3">
            {data.recent.length === 0 ? (
              <EmptyState
                icon={Clock}
                title="Noch keine Einträge"
                description="Erfassen Sie Ihre erste Arbeitszeit oder importieren Sie bestehende Excel-Aufzeichnungen."
                action={
                  <div className="flex gap-2">
                    <Button asChild size="sm"><Link to="/erfassen">Zeit erfassen</Link></Button>
                    <Button asChild size="sm" variant="secondary"><Link to="/export">Importieren</Link></Button>
                  </div>
                }
                className="py-6"
              />
            ) : (
              <ul className="divide-y divide-border">
                {data.recent.map((d) => <RecentRow key={d.date} day={d} />)}
              </ul>
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}

function RecentRow({ day }: { day: DaySummary }) {
  const { effective } = useFeatures();
  const r = day.record!;
  const range = r.intervals.length ? `${r.intervals[0].start}–${r.intervals[r.intervals.length - 1].end}` : null;
  return (
    <li>
      <Link
        to={`/erfassen/${day.date}`}
        className="flex items-center justify-between gap-3 rounded-md px-2 py-2 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="min-w-0">
          <span className="block tabular-nums">{WEEKDAY_SHORT_DE[day.weekday]}, {formatDateDE(day.date)}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {[range, r.absence ? ABSENCE_LABELS[r.absence.type] : null, r.note || null].filter(Boolean).join(' · ') || '–'}
          </span>
        </span>
        <span className="shrink-0 text-right tabular-nums">
          <span className="block font-medium">{formatMinutes(day.calc.actualMinutes)}</span>
          {effective.overtime && <span className={cn('block text-xs', diffClass(day.calc.diffMinutes))}>{formatMinutes(day.calc.diffMinutes, { sign: true })}</span>}
        </span>
      </Link>
    </li>
  );
}

function NoChartData() {
  return <EmptyState title="Noch keine Daten" description="Sobald Arbeitszeiten erfasst sind, erscheint hier die Auswertung." className="h-56" />;
}

function lighten(hex: string, amount: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const ch = (v: number) => Math.round(v + (255 - v) * amount).toString(16).padStart(2, '0');
  return `#${ch((n >> 16) & 255)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}

function useChartColors() {
  const { accent, resolvedTheme } = useTheme();
  const dark = resolvedTheme === 'dark';
  // Im Dark Mode dunkle Akzentfarben aufhellen, damit Diagramme lesbar bleiben
  return {
    accent: dark ? lighten(accent, 0.35) : accent,
    target: dark ? '#71717a' : '#a1a1aa',
    grid: dark ? '#27272a' : '#f0f0f2',
    axis: dark ? '#a1a1aa' : '#71717a',
    tooltipBg: dark ? '#18181b' : '#ffffff',
    tooltipBorder: dark ? '#3f3f46' : '#e4e4e7',
    text: dark ? '#fafafa' : '#18181b',
  };
}

const hours = (min: number) => Math.round((min / 60) * 100) / 100;

function HoursChart({ data }: { data: ChartPoint[] }) {
  const c = useChartColors();
  const rows = data.map((p) => ({ label: p.label, Ist: hours(p.actualMinutes), Soll: hours(p.targetMinutes), ist: p.actualMinutes, soll: p.targetMinutes }));
  return (
    <div className="h-64 w-full" role="img" aria-label="Balkendiagramm Ist- und Sollstunden">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 8, right: 4, left: -18, bottom: 0 }} barGap={2}>
          <CartesianGrid vertical={false} stroke={c.grid} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: c.axis, fontSize: 11 }} interval="preserveStartEnd" />
          <YAxis tickLine={false} axisLine={false} tick={{ fill: c.axis, fontSize: 11 }} width={44} tickFormatter={(v: number) => `${v} h`} />
          <RTooltip
            cursor={{ fill: c.grid }}
            contentStyle={{ background: c.tooltipBg, border: `1px solid ${c.tooltipBorder}`, borderRadius: 8, fontSize: 12, color: c.text }}
            labelStyle={{ color: c.text, fontWeight: 600 }}
            itemStyle={{ color: c.text }}
            formatter={(value, name) => [formatMinutes(Math.round(Number(value) * 60)), String(name)]}
          />
          <Bar dataKey="Soll" fill={c.target} radius={[3, 3, 0, 0]} maxBarSize={18} />
          <Bar dataKey="Ist" fill={c.accent} radius={[3, 3, 0, 0]} maxBarSize={18} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function BalanceChart({ data }: { data: BalancePoint[] }) {
  const c = useChartColors();
  const rows = data.map((p) => ({ label: formatDateDE(p.date).slice(0, 6), Saldo: hours(p.balanceMinutes), date: p.date }));
  return (
    <div className="h-64 w-full" role="img" aria-label="Flächendiagramm Überstundenkonto">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={rows} margin={{ top: 8, right: 4, left: -18, bottom: 0 }}>
          <defs>
            <linearGradient id="balanceFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={c.accent} stopOpacity={0.22} />
              <stop offset="100%" stopColor={c.accent} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke={c.grid} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: c.axis, fontSize: 11 }} interval="preserveStartEnd" minTickGap={24} />
          <YAxis tickLine={false} axisLine={false} tick={{ fill: c.axis, fontSize: 11 }} width={44} tickFormatter={(v: number) => `${v} h`} />
          <ReferenceLine y={0} stroke={c.axis} strokeOpacity={0.4} />
          <RTooltip
            contentStyle={{ background: c.tooltipBg, border: `1px solid ${c.tooltipBorder}`, borderRadius: 8, fontSize: 12, color: c.text }}
            labelStyle={{ color: c.text, fontWeight: 600 }}
            itemStyle={{ color: c.text }}
            labelFormatter={(_l, payload) => {
              const d = payload?.[0]?.payload?.date as string | undefined;
              return d ? `Stand ${formatDateDE(d)}` : '';
            }}
            formatter={(value) => [formatMinutes(Math.round(Number(value) * 60), { sign: true }), 'Saldo']}
          />
          <Area type="monotone" dataKey="Saldo" stroke={c.accent} strokeWidth={2} fill="url(#balanceFill)" dot={false} activeDot={{ r: 3 }} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export default DashboardPage;
