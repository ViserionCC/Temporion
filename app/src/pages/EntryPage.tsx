import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from '@/lib/router';
import { ChevronLeft, ChevronRight, Clock, CopyPlus, Info, Moon, Plus, Save, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  ABSENCE_LABELS, ABSENCE_TYPES, addDays, computeDay, defaultCreditMinutes, emptyComputation, formatDateDE, formatMinutes, isValidHHMM,
  isValidISODate, publicHolidayName, targetForDate, todayInTimeZone, validateDayInput, WEEKDAY_NAMES_DE, weekdayOf,
} from '@azb/shared';
import type {
  AbsenceType, BreakMode, DayComputation, DayInput, DaySummary, ISODate, TimeRange, UserSettings,
} from '@azb/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { Input, Textarea } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Segmented } from '@/components/ui/segmented';
import { TimeInput } from '@/components/ui/time-input';
import { DateInput } from '@/components/ui/date-input';
import { DurationInput } from '@/components/ui/duration-input';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip } from '@/components/ui/tooltip';
import { useFeatures } from '@/hooks/useFeatures';
import { useSettings } from '@/hooks/useSettings';
import { useDay, useDeleteDay, useSaveDay } from '@/hooks/useDays';
import { ApiError, errorMessage } from '@/lib/api';
import { cn, diffClass } from '@/lib/utils';
import { STATUS_BADGE } from '@/lib/status';

const MAX_ROWS = 10;
const EMPTY_INPUT_ERROR = 'Bitte Arbeitszeit, Abwesenheit oder Bemerkung erfassen.';

interface Row extends TimeRange {
  id: number;
}

interface FormState {
  intervals: Row[];
  breakMode: BreakMode;
  breaks: Row[];
  breakMinutes: number;
  note: string;
  absenceType: AbsenceType | 'none';
  creditCustom: boolean;
  creditedMinutes: number | null;
  absenceNote: string;
}

let rowSeq = 0;
const row = (r: TimeRange = { start: '', end: '' }): Row => ({ id: ++rowSeq, start: r.start, end: r.end });

function fromInput(input: DayInput | null): FormState {
  const i = input ?? { intervals: [], breakMode: 'none' as BreakMode, breaks: [], breakMinutes: 0, note: '', absence: null };
  return {
    intervals: i.intervals.length ? i.intervals.map(row) : [row()],
    breakMode: i.breakMode,
    breaks: i.breaks.map(row),
    breakMinutes: i.breakMinutes ?? 0,
    note: i.note ?? '',
    absenceType: i.absence?.type ?? 'none',
    creditCustom: i.absence?.creditedMinutes != null,
    creditedMinutes: i.absence?.creditedMinutes ?? null,
    absenceNote: i.absence?.note ?? '',
  };
}

const isBlankRow = (r: TimeRange) => !r.start.trim() && !r.end.trim();

/** Formularzustand → API-Eingabe (leere Zeilen werden ignoriert) */
export function toDayInput(s: FormState): DayInput {
  const intervals = s.intervals.filter((r) => !isBlankRow(r)).map(({ start, end }) => ({ start, end }));
  return {
    intervals,
    breakMode: s.breakMode,
    breaks: s.breakMode === 'intervals' ? s.breaks.filter((r) => !isBlankRow(r)).map(({ start, end }) => ({ start, end })) : [],
    // Ohne Arbeitszeit (z. B. nur Urlaub) gibt es keine Pause – sonst scheitert die Prüfung an der Standardpause
    breakMinutes: s.breakMode === 'duration' && intervals.length ? s.breakMinutes : 0,
    note: s.note,
    absence: s.absenceType === 'none'
      ? null
      : { type: s.absenceType, creditedMinutes: s.creditCustom ? s.creditedMinutes ?? 0 : null, note: s.absenceNote },
  };
}

/** Berechnung nur über gültige Teile der Eingabe (damit während der Eingabe immer ein Ergebnis da ist) */
export function computeLive(input: DayInput, target: number): DayComputation {
  const ok = (r: TimeRange) => isValidHHMM(r.start) && isValidHHMM(r.end) && r.start !== r.end;
  try {
    return computeDay({ ...input, intervals: input.intervals.filter(ok), breaks: input.breaks.filter(ok) }, target);
  } catch {
    return emptyComputation(target);
  }
}

export function EntryPage() {
  const { date: paramDate } = useParams();
  const settingsQ = useSettings();
  const settings = settingsQ.data;
  const today = todayInTimeZone(settings?.timezone ?? 'Europe/Vienna');
  const valid = !paramDate || isValidISODate(paramDate);
  const date = paramDate && valid ? paramDate : today;
  const dayQ = useDay(valid ? date : null);

  if (!valid) {
    return (
      <Alert variant="danger" title="Ungültiges Datum">
        Das Datum „{paramDate}“ ist ungültig. <Link className="font-medium underline" to="/erfassen">Zum heutigen Tag</Link>
      </Alert>
    );
  }
  if (settingsQ.error || dayQ.error) {
    return <Alert variant="danger" title="Daten konnten nicht geladen werden">{errorMessage(settingsQ.error ?? dayQ.error)}</Alert>;
  }
  if (!settings || dayQ.isPending) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-64" />
        <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
          <Skeleton className="h-96" />
          <Skeleton className="h-72" />
        </div>
      </div>
    );
  }
  const summary = dayQ.data ?? null;
  return (
    <EntryForm
      key={`${date}:${summary?.record?.updatedAt ?? 'neu'}`}
      date={date}
      today={today}
      settings={settings}
      summary={summary}
    />
  );
}

export function EntryForm({ date, today, settings, summary }: {
  date: ISODate;
  today: ISODate;
  settings: UserSettings;
  summary: DaySummary | null;
}) {
  const navigate = useNavigate();
  const { effective: feat } = useFeatures();
  const record = summary?.record ?? null;
  const initial = useMemo(() => fromInput(record), [record]);
  const [form, setForm] = useState<FormState>(initial);
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState<{ title: string; messages: string[] } | null>(null);
  const [pendingNav, setPendingNav] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const saveMut = useSaveDay();
  const deleteMut = useDeleteDay();
  const formRef = useRef<HTMLFormElement>(null);

  const weekday = weekdayOf(date);
  const holiday = publicHolidayName(date);
  const target = targetForDate(date, settings);
  const input = useMemo(() => toDayInput(form), [form]);
  const calc = useMemo(() => computeLive(input, target), [input, target]);
  const allErrors = useMemo(() => validateDayInput(input), [input]);
  const errors = submitted ? allErrors : allErrors.filter((e) => e !== EMPTY_INPUT_ERROR);
  const dirty = useMemo(() => JSON.stringify(input) !== JSON.stringify(toDayInput(initial)), [input, initial]);
  const defaults = settings.defaultIntervals[weekday] ?? [];

  const update = (patch: Partial<FormState>) => {
    setServerError(null);
    setForm((f) => ({ ...f, ...patch }));
  };
  const updateRow = (key: 'intervals' | 'breaks', id: number, patch: Partial<TimeRange>) =>
    update({ [key]: form[key].map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  const addRow = (key: 'intervals' | 'breaks') => {
    if (form[key].length >= MAX_ROWS) return;
    update({ [key]: [...form[key], row()] });
    // Fokus auf das neue Beginn-Feld
    requestAnimationFrame(() => {
      const inputs = formRef.current?.querySelectorAll<HTMLInputElement>(`[data-row="${key}"] input[data-part="start"]`);
      inputs?.[inputs.length - 1]?.focus();
    });
  };
  const removeRow = (key: 'intervals' | 'breaks', id: number) => {
    const next = form[key].filter((r) => r.id !== id);
    update({ [key]: key === 'intervals' && next.length === 0 ? [row()] : next });
  };

  const applyDefaults = () => {
    if (!defaults.length) {
      toast.info(`Für ${WEEKDAY_NAMES_DE[weekday]} sind keine Standardzeiten hinterlegt.`, {
        description: 'Standardzeiten legen Sie unter Einstellungen → Arbeitszeit fest.',
      });
      return;
    }
    update({ intervals: defaults.map(row) });
  };

  const go = useCallback((target: string) => {
    if (dirty) setPendingNav(target);
    else navigate(target);
  }, [dirty, navigate]);

  const save = useCallback(async () => {
    setSubmitted(true);
    if (allErrors.length) {
      toast.error('Bitte Eingaben prüfen', { description: allErrors[0] });
      return;
    }
    setServerError(null);
    try {
      await saveMut.mutateAsync({ date, input });
      toast.success(`${formatDateDE(date)} gespeichert`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setServerError({ title: 'Überschneidung mit einem anderen Eintrag', messages: [e.message, ...e.detailMessages] });
      } else if (e instanceof ApiError && e.status === 400) {
        setServerError({ title: e.message || 'Die Eingaben sind ungültig.', messages: e.detailMessages });
      } else {
        setServerError({ title: 'Speichern fehlgeschlagen', messages: [errorMessage(e)] });
      }
      toast.error('Speichern fehlgeschlagen', { description: errorMessage(e) });
    }
  }, [allErrors, date, input, saveMut]);

  const remove = async () => {
    try {
      await deleteMut.mutateAsync(date);
      setConfirmDelete(false);
      toast.success(`Eintrag vom ${formatDateDE(date)} gelöscht`);
    } catch (e) {
      toast.error('Löschen fehlgeschlagen', { description: errorMessage(e) });
    }
  };

  // Tastaturkürzel: Strg+S speichern, Alt+←/→ Vortag/Folgetag
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
      } else if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        go(`/erfassen/${addDays(date, e.key === 'ArrowLeft' ? -1 : 1)}`);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save, go, date]);

  // Warnung beim Verlassen der Seite mit ungespeicherten Änderungen
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const status = summary?.status;
  const defaultCredit = form.absenceType === 'none' ? 0 : defaultCreditMinutes(form.absenceType, target, calc.netMinutes);
  const noteOnly = !input.intervals.length && !input.absence && !!input.note.trim() && target > 0;

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {/* Kopfzeile mit Datumsnavigation */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-muted-foreground">Zeit erfassen</p>
          <h1 className="mt-0.5 flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
            {WEEKDAY_NAMES_DE[weekday]}, {formatDateDE(date)}
            {date === today && <Badge variant="accent">Heute</Badge>}
            {holiday && <Badge variant="neutral" className="text-holiday">{holiday}</Badge>}
            {status && status !== 'future' && status !== 'free' && STATUS_BADGE[status] && (
              <Badge variant={STATUS_BADGE[status].variant}>{STATUS_BADGE[status].label}</Badge>
            )}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Tooltip content="Vortag (Alt + ←)">
            <Button variant="secondary" size="icon" aria-label="Vortag" onClick={() => go(`/erfassen/${addDays(date, -1)}`)}>
              <ChevronLeft />
            </Button>
          </Tooltip>
          <DateInput aria-label="Datum" value={date} onChange={(d) => d && d !== date && go(`/erfassen/${d}`)} />
          <Tooltip content="Folgetag (Alt + →)">
            <Button variant="secondary" size="icon" aria-label="Folgetag" onClick={() => go(`/erfassen/${addDays(date, 1)}`)}>
              <ChevronRight />
            </Button>
          </Tooltip>
          {date !== today && (
            <Button variant="ghost" onClick={() => go(`/erfassen/${today}`)}>Heute</Button>
          )}
        </div>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-6">
          {/* Arbeitszeiten */}
          <Card>
            <CardHeader
              title="Arbeitszeiten"
              description="Beginn und Ende je Intervall (24 h). Lücken zwischen Intervallen zählen als Pause."
              actions={
                <Button variant="secondary" size="sm" onClick={applyDefaults} disabled={!defaults.length}>
                  <CopyPlus /> Standardzeiten übernehmen
                </Button>
              }
            />
            <CardContent className="space-y-3">
              <div className="space-y-2" data-row="intervals">
                {form.intervals.map((r, i) => (
                  <div key={r.id} className="flex flex-wrap items-center gap-2">
                    <span className={ROW_LABEL}>Intervall {i + 1}</span>
                    <TimeInput
                      data-part="start"
                      aria-label={`Intervall ${i + 1} Beginn`}
                      value={r.start}
                      onChange={(v) => updateRow('intervals', r.id, { start: v })}
                    />
                    <span className="text-muted-foreground" aria-hidden>–</span>
                    <TimeInput
                      data-part="end"
                      aria-label={`Intervall ${i + 1} Ende`}
                      value={r.end}
                      onChange={(v) => updateRow('intervals', r.id, { end: v })}
                    />
                    <IntervalLength range={r} />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Intervall ${i + 1} entfernen`}
                      onClick={() => removeRow('intervals', r.id)}
                      disabled={form.intervals.length === 1 && isBlankRow(r)}
                    >
                      <X />
                    </Button>
                  </div>
                ))}
              </div>
              <Button variant="ghost" size="sm" onClick={() => addRow('intervals')} disabled={form.intervals.length >= MAX_ROWS}>
                <Plus /> Intervall hinzufügen
              </Button>
            </CardContent>
          </Card>

          {/* Pausen */}
          <Card>
            <CardHeader title="Pausen" description="Zusätzlich zu den Lücken zwischen den Intervallen." />
            <CardContent className="space-y-4">
              <Segmented<BreakMode>
                aria-label="Pausenmodus"
                value={form.breakMode}
                onChange={(m) => update({
                  breakMode: m,
                  breakMinutes: m === 'duration' && !form.breakMinutes ? settings.defaultBreakMinutes : form.breakMinutes,
                  breaks: m === 'intervals' && !form.breaks.length ? [row()] : form.breaks,
                })}
                options={[
                  { value: 'none', label: 'Nur Lücken' },
                  { value: 'intervals', label: 'Von – bis' },
                  { value: 'duration', label: 'Dauer' },
                ]}
              />
              {form.breakMode === 'intervals' && (
                <div className="space-y-2" data-row="breaks">
                  {form.breaks.map((r, i) => (
                    <div key={r.id} className="flex flex-wrap items-center gap-2">
                      <span className={ROW_LABEL}>Pause {i + 1}</span>
                      <TimeInput data-part="start" aria-label={`Pause ${i + 1} Beginn`} value={r.start} onChange={(v) => updateRow('breaks', r.id, { start: v })} />
                      <span className="text-muted-foreground" aria-hidden>–</span>
                      <TimeInput data-part="end" aria-label={`Pause ${i + 1} Ende`} value={r.end} onChange={(v) => updateRow('breaks', r.id, { end: v })} />
                      <IntervalLength range={r} />
                      <Button variant="ghost" size="icon-sm" aria-label={`Pause ${i + 1} entfernen`} onClick={() => removeRow('breaks', r.id)}>
                        <X />
                      </Button>
                    </div>
                  ))}
                  <Button variant="ghost" size="sm" onClick={() => addRow('breaks')} disabled={form.breaks.length >= MAX_ROWS}>
                    <Plus /> Pause hinzufügen
                  </Button>
                </div>
              )}
              {form.breakMode === 'duration' && (
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor="break-minutes">Pausendauer</Label>
                  <Input
                    id="break-minutes"
                    type="number"
                    min={0}
                    max={1440}
                    step={5}
                    className="w-24 text-right tabular-nums"
                    value={Number.isFinite(form.breakMinutes) ? form.breakMinutes : 0}
                    onChange={(e) => update({ breakMinutes: Math.max(0, Math.round(Number(e.target.value) || 0)) })}
                  />
                  <span className="text-[13px] text-muted-foreground">Minuten ({formatMinutes(form.breakMinutes || 0)} h)</span>
                </div>
              )}
              {form.breakMode === 'none' && (
                <p className="text-[13px] text-muted-foreground">Pausen ergeben sich ausschließlich aus den Lücken zwischen den Arbeitsintervallen.</p>
              )}
            </CardContent>
          </Card>

          {/* Abwesenheit */}
          <Card>
            <CardHeader title="Abwesenheit" description={feat.compTime ? 'Urlaub, Krankenstand, Arztbesuch, Feiertag, Zeitausgleich oder Sonstiges.' : 'Urlaub, Krankenstand, Arztbesuch, Feiertag oder Sonstiges.'} />
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Art" htmlFor="absence-type">
                  <Select
                    id="absence-type"
                    value={form.absenceType}
                    onValueChange={(v) => update({ absenceType: v as AbsenceType | 'none' })}
                    options={[{ value: 'none', label: 'Keine Abwesenheit' }, ...ABSENCE_TYPES.filter((t) => t !== 'comp_time' || feat.compTime || form.absenceType === 'comp_time').map((t) => ({ value: t, label: ABSENCE_LABELS[t] }))]}
                  />
                </Field>
                {form.absenceType !== 'none' && (
                  <Field label="Notiz zur Abwesenheit" htmlFor="absence-note">
                    <Input id="absence-note" maxLength={500} value={form.absenceNote} onChange={(e) => update({ absenceNote: e.target.value })} />
                  </Field>
                )}
              </div>
              {form.absenceType !== 'none' && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-muted/50 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <Switch
                      id="credit-custom"
                      checked={form.creditCustom}
                      onCheckedChange={(c) => update({ creditCustom: c, creditedMinutes: c ? form.creditedMinutes ?? defaultCredit : null })}
                    />
                    <Label htmlFor="credit-custom">Gutschrift abweichend festlegen</Label>
                  </div>
                  {form.creditCustom ? (
                    <DurationInput aria-label="Gutschrift" value={form.creditedMinutes ?? 0} onChange={(m) => update({ creditedMinutes: m ?? 0 })} />
                  ) : (
                    <span className="text-[13px] text-muted-foreground">
                      Standard: <span className="font-medium tabular-nums text-foreground">{formatMinutes(defaultCredit)}</span>
                      {form.absenceType === 'comp_time' ? ' (Zeitausgleich)' : form.absenceType === 'doctor' ? ' (auf das Soll fehlende Zeit)' : ' (Soll des Tages)'}
                    </span>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Bemerkung */}
          <Card>
            <CardHeader title="Bemerkung" />
            <CardContent>
              <Textarea
                aria-label="Bemerkung"
                maxLength={2000}
                placeholder="Optional, z. B. Dienstreise, Homeoffice …"
                value={form.note}
                onChange={(e) => update({ note: e.target.value })}
              />
            </CardContent>
          </Card>
        </div>

        {/* Live-Berechnung */}
        <div className="space-y-4 lg:sticky lg:top-20">
          <Card>
            <CardHeader title="Berechnung" description="Wird während der Eingabe aktualisiert." />
            <CardContent className="pt-4">
              <dl className="space-y-2 text-sm">
                <CalcRow label="Anwesenheit" value={formatMinutes(calc.presenceMinutes)} testId="calc-presence" />
                <CalcRow label="Pause" value={formatMinutes(calc.breakMinutes)} testId="calc-break" />
                <CalcRow label="Netto" value={formatMinutes(calc.netMinutes)} testId="calc-net" strong />
                {calc.creditedMinutes > 0 && <CalcRow label="Gutschrift" value={formatMinutes(calc.creditedMinutes)} testId="calc-credit" />}
                <div className="my-2 border-t border-border" />
                <CalcRow label="Ist" value={formatMinutes(calc.actualMinutes)} testId="calc-actual" />
                <CalcRow label="Soll" value={formatMinutes(calc.targetMinutes)} testId="calc-target" />
                {feat.overtime && <>
                <div className="flex items-center justify-between rounded-lg bg-muted px-3 py-2">
                  <dt className="font-medium">Differenz</dt>
                  <dd data-testid="calc-diff" className={cn('text-base font-semibold tabular-nums', diffClass(calc.diffMinutes))}>
                    {formatMinutes(calc.diffMinutes, { sign: true })}
                  </dd>
                </div>
                <p className="text-[13px] text-muted-foreground" data-testid="calc-over-under">
                  {calc.overtimeMinutes > 0
                    ? <>Überstunden: <span className="font-medium tabular-nums text-success">{formatMinutes(calc.overtimeMinutes)}</span></>
                    : calc.undertimeMinutes > 0
                      ? <>Minusstunden: <span className="font-medium tabular-nums text-danger">{formatMinutes(calc.undertimeMinutes)}</span></>
                      : 'Soll genau erfüllt.'}
                </p>
                </>}
              </dl>
              {noteOnly && (
                <div className="mt-4 flex gap-2 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info">
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>Eine Bemerkung allein zählt als 0 Stunden. Für einen Arztbesuch wählen Sie die Abwesenheit „Arztbesuch“, dann wird die Zeit gutgeschrieben.</span>
                </div>
              )}
              {calc.crossesMidnight && (
                <div className="mt-4 flex gap-2 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info">
                  <Moon className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>Die Arbeitszeit reicht über Mitternacht. Der Eintrag zählt zum Datum des Arbeitsbeginns.</span>
                </div>
              )}
              {holiday && settings.autoPublicHolidays && (
                <div className="mt-4 flex gap-2 rounded-lg bg-muted px-3 py-2 text-[13px] text-muted-foreground">
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>Gesetzlicher Feiertag ({holiday}) – Soll 0:00.</span>
                </div>
              )}
            </CardContent>
            <CardFooter className="justify-between">
              {record ? (
                <Button variant="danger-ghost" size="sm" onClick={() => setConfirmDelete(true)}>
                  <Trash2 /> Löschen
                </Button>
              ) : <span className="text-xs text-muted-foreground">Noch nicht gespeichert</span>}
              <div className="flex gap-2">
                {dirty && (
                  <Button variant="ghost" size="sm" onClick={() => { setForm(initial); setSubmitted(false); setServerError(null); }}>
                    Verwerfen
                  </Button>
                )}
                <Button type="submit" size="sm" loading={saveMut.isPending} disabled={!dirty && !!record}>
                  <Save /> Speichern
                </Button>
              </div>
            </CardFooter>
          </Card>

          {(errors.length > 0 || serverError) && (
            <div className="space-y-3" aria-live="polite">
              {serverError && (
                <Alert variant="danger" title={serverError.title}>
                  {serverError.messages.length > 0 && (
                    <ul className="list-disc space-y-0.5 pl-4">
                      {[...new Set(serverError.messages)].filter((m) => m !== serverError.title).map((m) => <li key={m}>{m}</li>)}
                    </ul>
                  )}
                </Alert>
              )}
              {errors.length > 0 && (
                <Alert variant="warning" title="Bitte prüfen">
                  <ul className="list-disc space-y-0.5 pl-4" data-testid="validation-errors">
                    {errors.map((m) => <li key={m}>{m}</li>)}
                  </ul>
                </Alert>
              )}
            </div>
          )}

          <p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
            <Clock className="size-3.5" aria-hidden />
            Strg + S speichert · Alt + ←/→ wechselt den Tag
          </p>
        </div>
      </div>

      <ConfirmDialog
        open={pendingNav !== null}
        onOpenChange={(o) => !o && setPendingNav(null)}
        title="Ungespeicherte Änderungen verwerfen?"
        description="Die Änderungen an diesem Tag wurden noch nicht gespeichert."
        confirmLabel="Verwerfen"
        destructive
        onConfirm={() => {
          const t = pendingNav;
          setPendingNav(null);
          if (t) navigate(t);
        }}
      />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Eintrag vom ${formatDateDE(date)} löschen?`}
        description="Arbeitszeiten, Pausen, Abwesenheit und Bemerkung dieses Tages werden endgültig gelöscht."
        confirmLabel="Endgültig löschen"
        destructive
        loading={deleteMut.isPending}
        onConfirm={remove}
      />
    </form>
  );
}

function CalcRow({ label, value, testId, strong }: { label: string; value: string; testId: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <dt className="text-muted-foreground">{label}</dt>
      <dd data-testid={testId} className={cn('tabular-nums', strong ? 'font-semibold text-foreground' : 'font-medium')}>{value}</dd>
    </div>
  );
}

/* Schmale Handys: Bezeichnung und Dauer in der ersten Zeile, „Beginn – Ende“ zusammen in der zweiten */
const ROW_LABEL = '-order-2 w-[calc(100%-3.5rem)] text-[13px] text-muted-foreground sm:order-none sm:w-20';
const ROW_LENGTH = '-order-1 w-12 text-right text-[13px] tabular-nums text-muted-foreground sm:order-none';

function IntervalLength({ range }: { range: TimeRange }) {
  if (!isValidHHMM(range.start) || !isValidHHMM(range.end) || range.start === range.end) {
    return <span className={ROW_LENGTH} />;
  }
  const c = computeDay({ intervals: [range], breakMode: 'none', breaks: [], breakMinutes: 0, note: '', absence: null }, 0);
  return (
    <span className={ROW_LENGTH}>
      {formatMinutes(c.intervalMinutes)}
    </span>
  );
}

export default EntryPage;
