import { useMemo, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  computeDay, DEFAULT_SETTINGS, formatMinutes, isValidHHMM, validateDayInput, WEEKDAY_NAMES_DE, WEEKDAYS,
} from '@azb/shared';
import type { TimeRange, UserSettings, Weekday } from '@azb/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Alert } from '@/components/ui/alert';
import { TimeInput } from '@/components/ui/time-input';
import { DateInput } from '@/components/ui/date-input';
import { DurationInput } from '@/components/ui/duration-input';
import { useUpdateSettings } from '@/hooks/useSettings';
import { ApiError, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';

type WorktimeKeys =
  | 'weeklyTargetMinutes' | 'defaultIntervals' | 'defaultBreakMinutes' | 'autoPublicHolidays' | 'balanceStartDate'
  | 'balanceStartMinutes' | 'vacationDaysPerYear' | 'vacationYearStart' | 'autoVacationDays' | 'employeeName' | 'timezone';
type Worktime = Pick<UserSettings, WorktimeKeys>;

function pick(s: UserSettings): Worktime {
  return {
    weeklyTargetMinutes: { ...s.weeklyTargetMinutes },
    defaultIntervals: Object.fromEntries(WEEKDAYS.map((w) => [w, (s.defaultIntervals[w] ?? []).map((r) => ({ ...r }))])) as Record<Weekday, TimeRange[]>,
    defaultBreakMinutes: s.defaultBreakMinutes,
    autoPublicHolidays: s.autoPublicHolidays,
    balanceStartDate: s.balanceStartDate,
    balanceStartMinutes: s.balanceStartMinutes,
    vacationDaysPerYear: s.vacationDaysPerYear,
    vacationYearStart: s.vacationYearStart,
    autoVacationDays: [...s.autoVacationDays],
    employeeName: s.employeeName,
    timezone: s.timezone,
  };
}

function supportedTimeZones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? ['Europe/Vienna'];
  } catch {
    return ['Europe/Vienna'];
  }
}

function isValidTimeZone(tz: string): boolean {
  if (!/^[A-Za-z]/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('de-AT', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function WorktimeTab({ settings }: { settings: UserSettings }) {
  const initial = useMemo(() => pick(settings), [settings]);
  const [v, setV] = useState<Worktime>(initial);
  // Merkt sich den Sollwert eines Tages beim Deaktivieren, um ihn beim Aktivieren wiederherzustellen
  const [lastTarget, setLastTarget] = useState<Partial<Record<Weekday, number>>>({});
  const mut = useUpdateSettings();
  const zones = useMemo(supportedTimeZones, []);

  const set = <K extends keyof Worktime>(k: K, val: Worktime[K]) => setV((p) => ({ ...p, [k]: val }));
  const setTarget = (w: Weekday, min: number) => set('weeklyTargetMinutes', { ...v.weeklyTargetMinutes, [w]: min });
  const setIntervals = (w: Weekday, list: TimeRange[]) => set('defaultIntervals', { ...v.defaultIntervals, [w]: list });

  const toggleWorkday = (w: Weekday, on: boolean) => {
    if (on) {
      const restore = lastTarget[w] || DEFAULT_SETTINGS.weeklyTargetMinutes[w] || 480;
      setTarget(w, restore);
    } else {
      setLastTarget((p) => ({ ...p, [w]: v.weeklyTargetMinutes[w] }));
      setTarget(w, 0);
    }
  };

  const weeklyTotal = WEEKDAYS.reduce((a, w) => a + (v.weeklyTargetMinutes[w] || 0), 0);
  const workdays = WEEKDAYS.filter((w) => v.weeklyTargetMinutes[w] > 0).length;

  const errors = useMemo(() => {
    const out: string[] = [];
    for (const w of WEEKDAYS) {
      const list = v.defaultIntervals[w] ?? [];
      if (list.some((r) => !isValidHHMM(r.start) || !isValidHHMM(r.end))) {
        out.push(`${WEEKDAY_NAMES_DE[w]}: Standardzeiten im Format HH:MM angeben.`);
        continue;
      }
      if (list.length) {
        const errs = validateDayInput({ intervals: list, breakMode: 'none', breaks: [], breakMinutes: 0, note: '', absence: null });
        for (const e of errs) out.push(`${WEEKDAY_NAMES_DE[w]}: ${e}`);
      }
      if (v.weeklyTargetMinutes[w] > 1440) out.push(`${WEEKDAY_NAMES_DE[w]}: Soll darf 24:00 nicht überschreiten.`);
    }
    if (!isValidTimeZone(v.timezone)) out.push('Ungültige Zeitzone.');
    if (!Number.isFinite(v.vacationDaysPerYear) || v.vacationDaysPerYear < 0 || v.vacationDaysPerYear > 366) out.push('Urlaubstage müssen zwischen 0 und 366 liegen.');
    if (!Number.isInteger(v.defaultBreakMinutes) || v.defaultBreakMinutes < 0 || v.defaultBreakMinutes > 1440) out.push('Standard-Pause muss zwischen 0 und 1440 Minuten liegen.');
    if (v.employeeName.length > 100) out.push('Name für den Export ist zu lang (max. 100 Zeichen).');
    return out;
  }, [v]);

  const dirty = JSON.stringify(v) !== JSON.stringify(initial);

  const save = () => {
    if (errors.length) {
      toast.error('Bitte Eingaben prüfen', { description: errors[0] });
      return;
    }
    mut.mutate({ ...v, employeeName: v.employeeName.trim(), timezone: v.timezone.trim() }, {
      onSuccess: () => toast.success('Arbeitszeitmodell gespeichert'),
      onError: (e) => toast.error('Speichern fehlgeschlagen', { description: errorMessage(e) }),
    });
  };

  return (
    <div className="max-w-5xl space-y-6">
      <Card>
        <CardHeader
          title="Wochenarbeitszeit"
          description="Sollzeit je Wochentag (H:MM), Arbeitstage und Standardzeiten für „Standardzeiten übernehmen“."
          actions={
            <div className="text-right text-[13px] text-muted-foreground">
              <span className="font-semibold tabular-nums text-foreground">{formatMinutes(weeklyTotal)} h</span> / Woche · {workdays} Arbeitstage
            </div>
          }
        />
        <CardContent className="divide-y divide-border p-0">
          {WEEKDAYS.map((w) => {
            const on = v.weeklyTargetMinutes[w] > 0;
            const list = v.defaultIntervals[w] ?? [];
            const valid = list.every((r) => isValidHHMM(r.start) && isValidHHMM(r.end) && r.start !== r.end);
            const net = valid && list.length
              ? computeDay({ intervals: list, breakMode: 'none', breaks: [], breakMinutes: 0, note: '', absence: null }, 0).netMinutes
              : null;
            return (
              <div key={w} className={cn('grid gap-3 px-5 py-4 md:grid-cols-[9rem_8rem_minmax(0,1fr)] md:items-start', !on && 'bg-muted/30')}>
                <div className="flex items-center gap-2.5 md:pt-1.5">
                  <Switch id={`wd-${w}`} checked={on} onCheckedChange={(c) => toggleWorkday(w, c)} aria-label={`${WEEKDAY_NAMES_DE[w]} ist Arbeitstag`} />
                  <Label htmlFor={`wd-${w}`} className={cn(!on && 'text-muted-foreground')}>{WEEKDAY_NAMES_DE[w]}</Label>
                </div>
                <div className="flex items-center gap-2">
                  <DurationInput
                    aria-label={`Soll ${WEEKDAY_NAMES_DE[w]}`}
                    value={v.weeklyTargetMinutes[w]}
                    onChange={(m) => setTarget(w, Math.min(1440, Math.max(0, m ?? 0)))}
                    disabled={!on}
                  />
                  <span className="text-xs text-muted-foreground md:hidden">Soll</span>
                </div>
                <div className="space-y-2">
                  {list.map((r, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2">
                      <TimeInput aria-label={`${WEEKDAY_NAMES_DE[w]} Intervall ${i + 1} Beginn`} value={r.start}
                        onChange={(val) => setIntervals(w, list.map((x, j) => (j === i ? { ...x, start: val } : x)))} />
                      <span className="text-muted-foreground" aria-hidden>–</span>
                      <TimeInput aria-label={`${WEEKDAY_NAMES_DE[w]} Intervall ${i + 1} Ende`} value={r.end}
                        onChange={(val) => setIntervals(w, list.map((x, j) => (j === i ? { ...x, end: val } : x)))} />
                      <Button variant="ghost" size="icon-sm" aria-label={`${WEEKDAY_NAMES_DE[w]} Intervall ${i + 1} entfernen`}
                        onClick={() => setIntervals(w, list.filter((_, j) => j !== i))}>
                        <X />
                      </Button>
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center gap-3">
                    <Button variant="ghost" size="sm" onClick={() => setIntervals(w, [...list, { start: '', end: '' }])} disabled={list.length >= 10}>
                      <Plus /> Standardzeit
                    </Button>
                    {net !== null && (
                      <span className={cn('text-xs tabular-nums', net === v.weeklyTargetMinutes[w] ? 'text-muted-foreground' : 'text-warning')}>
                        Summe {formatMinutes(net)}{net !== v.weeklyTargetMinutes[w] && ` (Soll ${formatMinutes(v.weeklyTargetMinutes[w])})`}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader title="Regeln & Konto" />
        <CardContent className="grid gap-5 sm:grid-cols-2">
          <Field label="Standard-Pause (Minuten)" htmlFor="def-break" hint="Vorschlag beim Pausenmodus „Dauer“.">
            <Input id="def-break" type="number" min={0} max={1440} step={5} className="w-28 tabular-nums" value={v.defaultBreakMinutes}
              onChange={(e) => set('defaultBreakMinutes', Math.max(0, Math.round(Number(e.target.value) || 0)))} />
          </Field>
          <div className="space-y-1.5">
            <Label htmlFor="auto-hol">Gesetzliche Feiertage automatisch</Label>
            <div className="flex items-center gap-2.5 pt-1">
              <Switch id="auto-hol" checked={v.autoPublicHolidays} onCheckedChange={(c) => set('autoPublicHolidays', c)} />
              <span className="text-[13px] text-muted-foreground">Österreichische Feiertage mit Soll 0:00</span>
            </div>
          </div>
          <Field label="Überstunden-Startsaldo" htmlFor="bal-min" hint="Übertrag aus früheren Aufzeichnungen, z. B. +12:30 oder -3:00.">
            <DurationInput id="bal-min" allowNegative value={v.balanceStartMinutes} onChange={(m) => set('balanceStartMinutes', m ?? 0)} className="w-28" />
          </Field>
          <Field label="Startdatum Überstundenkonto" htmlFor="bal-date" hint="Leer = alle Einträge zählen.">
            <DateInput id="bal-date" allowEmpty value={v.balanceStartDate} onChange={(d) => set('balanceStartDate', d)} />
          </Field>
          <Field label="Urlaubsjahr beginnt am" htmlFor="vac-start-d" hint="Eintrittsdatum, z. B. 18.3. – das Urlaubsjahr läuft dann bis 17.3.">
            <div className="flex items-center gap-2">
              <Input id="vac-start-d" type="number" min={1} max={31} aria-label="Tag" className="w-20 tabular-nums"
                value={Number(v.vacationYearStart.slice(3))}
                onChange={(e) => set('vacationYearStart', `${v.vacationYearStart.slice(0, 2)}-${String(Math.min(31, Math.max(1, Number(e.target.value) || 1))).padStart(2, '0')}`)} />
              <span aria-hidden>.</span>
              <Input id="vac-start-m" type="number" min={1} max={12} aria-label="Monat" className="w-20 tabular-nums"
                value={Number(v.vacationYearStart.slice(0, 2))}
                onChange={(e) => set('vacationYearStart', `${String(Math.min(12, Math.max(1, Number(e.target.value) || 1))).padStart(2, '0')}-${v.vacationYearStart.slice(3)}`)} />
              <span aria-hidden>.</span>
            </div>
          </Field>
          <div className="space-y-1.5">
            <Label>Automatische Urlaubstage</Label>
            {[['12-24', '24.12. (Heiliger Abend)'], ['12-31', '31.12. (Silvester)']].map(([key, label]) => (
              <div key={key} className="flex items-center gap-2.5 pt-1">
                <Switch aria-label={label} checked={v.autoVacationDays.includes(key)}
                  onCheckedChange={(c) => set('autoVacationDays', c ? [...new Set([...v.autoVacationDays, key])] : v.autoVacationDays.filter((k) => k !== key))} />
                <span className="text-[13px] text-muted-foreground">{label} zählt als ganzer Urlaubstag</span>
              </div>
            ))}
          </div>
          <Field label="Urlaubstage pro Urlaubsjahr" htmlFor="vac">
            <Input id="vac" type="number" min={0} max={366} step={0.5} className="w-28 tabular-nums" value={v.vacationDaysPerYear}
              onChange={(e) => set('vacationDaysPerYear', Number(e.target.value))} />
          </Field>
          <Field label="Name für Export („DN“)" htmlFor="emp-name" hint="Erscheint im Excel-Export als Dienstnehmer.">
            <Input id="emp-name" maxLength={100} value={v.employeeName} onChange={(e) => set('employeeName', e.target.value)} />
          </Field>
          <Field label="Zeitzone" htmlFor="tz" hint="Bestimmt „heute“ für fehlende Einträge und Auswertungen.">
            <Input id="tz" list="tz-list" value={v.timezone} aria-invalid={!isValidTimeZone(v.timezone) || undefined}
              onChange={(e) => set('timezone', e.target.value)} />
            <datalist id="tz-list">{zones.map((z) => <option key={z} value={z} />)}</datalist>
          </Field>
        </CardContent>
        {(errors.length > 0 || (mut.error instanceof ApiError && mut.error.detailMessages.length > 0)) && (
          <div className="px-5 pb-5">
            <Alert variant="warning" title="Bitte prüfen">
              <ul className="list-disc pl-4">
                {errors.map((e) => <li key={e}>{e}</li>)}
                {mut.error instanceof ApiError && mut.error.detailMessages.map((e) => <li key={e}>{e}</li>)}
              </ul>
            </Alert>
          </div>
        )}
        <CardFooter>
          {dirty && <Button variant="ghost" onClick={() => setV(initial)}>Verwerfen</Button>}
          <Button onClick={save} loading={mut.isPending} disabled={!dirty}>Speichern</Button>
        </CardFooter>
      </Card>
    </div>
  );
}
