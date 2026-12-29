import { useState } from 'react';
import { useNavigate } from '@/lib/router';
import { CalendarDays, CheckCircle2, FileSpreadsheet, PencilLine } from 'lucide-react';
import { toast } from 'sonner';
import { DEFAULT_APP_NAME, DEFAULT_SETTINGS, formatMinutes, WEEKDAY_NAMES_DE, WEEKDAYS } from '@azb/shared';
import type { UserSettings, Weekday } from '@azb/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { DateInput } from '@/components/ui/date-input';
import { DurationInput } from '@/components/ui/duration-input';
import { useBranding } from '@/hooks/useBranding';
import { useSettings, useUpdateSettings } from '@/hooks/useSettings';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';

const STEPS = ['Willkommen', 'Persönliches', 'Arbeitszeit', 'So geht’s'] as const;

/**
 * Einrichtungsassistent bei der ersten Anmeldung: Name, Urlaub, Sollzeiten und eine kurze Einführung.
 * „Überspringen“ und „Fertig“ setzen onboardingDone (pro Benutzer, serverseitig gespeichert).
 */
export function OnboardingDialog() {
  const { data: settings } = useSettings();
  if (!settings || settings.onboardingDone) return null;
  return <Wizard settings={settings} />;
}

function Wizard({ settings }: { settings: UserSettings }) {
  const { data: branding } = useBranding();
  const appName = branding?.appName ?? DEFAULT_APP_NAME;
  const navigate = useNavigate();
  const upd = useUpdateSettings();
  const [step, setStep] = useState(0);
  const [v, setV] = useState({
    employeeName: settings.employeeName,
    vacationDaysPerYear: settings.vacationDaysPerYear,
    vacationYearStart: settings.vacationYearStart,
    balanceStartDate: settings.balanceStartDate,
    balanceStartMinutes: settings.balanceStartMinutes,
    weeklyTargetMinutes: { ...settings.weeklyTargetMinutes } as Record<Weekday, number>,
  });
  const set = <K extends keyof typeof v>(k: K, val: (typeof v)[K]) => setV((p) => ({ ...p, [k]: val }));
  const setTarget = (w: Weekday, m: number) => set('weeklyTargetMinutes', { ...v.weeklyTargetMinutes, [w]: m });
  const total = WEEKDAYS.reduce((a, w) => a + (v.weeklyTargetMinutes[w] || 0), 0);

  const finish = (save: boolean, goTo?: string) => {
    const patch: Partial<UserSettings> = { onboardingDone: true };
    if (save) {
      patch.employeeName = v.employeeName.trim();
      patch.vacationDaysPerYear = v.vacationDaysPerYear;
      patch.vacationYearStart = v.vacationYearStart;
      patch.balanceStartDate = v.balanceStartDate;
      patch.balanceStartMinutes = v.balanceStartMinutes;
      patch.weeklyTargetMinutes = v.weeklyTargetMinutes;
    }
    upd.mutate(patch, {
      onSuccess: () => { if (save) toast.success('Einrichtung gespeichert'); if (goTo) navigate(goTo); },
      onError: (e) => toast.error('Speichern fehlgeschlagen', { description: errorMessage(e) }),
    });
  };

  const stepError =
    step === 1 && (!Number.isFinite(v.vacationDaysPerYear) || v.vacationDaysPerYear < 0 || v.vacationDaysPerYear > 366)
      ? 'Urlaubstage müssen zwischen 0 und 366 liegen.'
      : step === 2 && WEEKDAYS.some((w) => v.weeklyTargetMinutes[w] > 1440)
        ? 'Das Soll eines Tages darf 24:00 nicht überschreiten.'
        : null;

  const last = step === STEPS.length - 1;
  return (
    <Dialog
      open
      onOpenChange={() => { /* nur über die Buttons schließen, damit die Einrichtung nicht versehentlich verloren geht */ }}
      title={step === 0 ? `Willkommen bei ${appName}` : STEPS[step]}
      description={`Schritt ${step + 1} von ${STEPS.length}`}
      className="max-w-xl"
      footer={
        <>
          <Button variant="ghost" onClick={() => finish(false)} disabled={upd.isPending}>Überspringen</Button>
          {step > 0 && <Button variant="secondary" onClick={() => setStep(step - 1)} disabled={upd.isPending}>Zurück</Button>}
          {last ? (
            <Button loading={upd.isPending} onClick={() => finish(true, '/erfassen')}>Fertig, ersten Tag eintragen</Button>
          ) : (
            <Button disabled={!!stepError} onClick={() => setStep(step + 1)}>Weiter</Button>
          )}
        </>
      }
    >
      <div className="flex gap-1.5" aria-hidden>
        {STEPS.map((s, i) => <div key={s} className={cn('h-1 flex-1 rounded-full', i <= step ? 'bg-accent' : 'bg-muted')} />)}
      </div>

      {step === 0 && (
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>
            Hier erfassen Sie Ihre Arbeitszeiten, sehen Überstunden und Urlaub und laden Ihre Aufzeichnung als Excel-Datei herunter.
            Ihre Daten werden verschlüsselt gespeichert, auch Administratoren können sie nicht einsehen.
          </p>
          <p>In wenigen Schritten richten wir ein:</p>
          <ul className="space-y-1.5">
            <li className="flex gap-2"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-accent-text" /> Ihren Namen für den Export und Ihren Urlaubsanspruch</li>
            <li className="flex gap-2"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-accent-text" /> Ihre tägliche Sollarbeitszeit</li>
            <li className="flex gap-2"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-accent-text" /> Eine kurze Einführung in das Eintragen der Zeiten</li>
          </ul>
          <p>Alles lässt sich später unter <strong className="text-foreground">Einstellungen</strong> ändern.</p>
        </div>
      )}

      {step === 1 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name für den Export („DN“)" htmlFor="ob-name" hint="Erscheint in der Excel-Datei als Dienstnehmer.">
            <Input id="ob-name" maxLength={100} value={v.employeeName} onChange={(e) => set('employeeName', e.target.value)} autoFocus />
          </Field>
          <Field label="Urlaubstage pro Jahr" htmlFor="ob-vac">
            <Input id="ob-vac" type="number" min={0} max={366} step={0.5} className="w-28 tabular-nums" value={v.vacationDaysPerYear}
              onChange={(e) => set('vacationDaysPerYear', Number(e.target.value))} />
          </Field>
          <Field label="Urlaubsjahr beginnt am" htmlFor="ob-vs-d" hint="Eintrittsdatum, z. B. 18.3.">
            <div className="flex items-center gap-2">
              <Input id="ob-vs-d" type="number" min={1} max={31} aria-label="Tag" className="w-20 tabular-nums" value={Number(v.vacationYearStart.slice(3))}
                onChange={(e) => set('vacationYearStart', `${v.vacationYearStart.slice(0, 2)}-${String(Math.min(31, Math.max(1, Number(e.target.value) || 1))).padStart(2, '0')}`)} />
              <span aria-hidden>.</span>
              <Input type="number" min={1} max={12} aria-label="Monat" className="w-20 tabular-nums" value={Number(v.vacationYearStart.slice(0, 2))}
                onChange={(e) => set('vacationYearStart', `${String(Math.min(12, Math.max(1, Number(e.target.value) || 1))).padStart(2, '0')}-${v.vacationYearStart.slice(3)}`)} />
              <span aria-hidden>.</span>
            </div>
          </Field>
          <Field label="Aufzeichnung beginnt am" htmlFor="ob-bal" hint="Ab diesem Datum zählt das Überstundenkonto. Leer = alle Einträge.">
            <DateInput id="ob-bal" allowEmpty value={v.balanceStartDate} onChange={(d) => set('balanceStartDate', d)} />
          </Field>
          <Field label="Überstunden-Übertrag" htmlFor="ob-sal" hint="Saldo bei Beginn, z. B. +12:30 oder −3:00. Sonst 0:00.">
            <DurationInput id="ob-sal" allowNegative value={v.balanceStartMinutes} onChange={(m) => set('balanceStartMinutes', m ?? 0)} className="w-28" />
          </Field>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="text-muted-foreground">Vorlagen:</span>
            <Button size="sm" variant="secondary" onClick={() => set('weeklyTargetMinutes', { ...DEFAULT_SETTINGS.weeklyTargetMinutes })}>38,5 h (Mo 9 · Di–Do 8 · Fr 5,5)</Button>
            <Button size="sm" variant="secondary" onClick={() => set('weeklyTargetMinutes', { 1: 480, 2: 480, 3: 480, 4: 480, 5: 480, 6: 0, 7: 0 })}>40 h (Mo–Fr je 8)</Button>
          </div>
          <div className="divide-y divide-border rounded-lg border border-border">
            {WEEKDAYS.map((w) => {
              const on = v.weeklyTargetMinutes[w] > 0;
              return (
                <div key={w} className={cn('flex items-center gap-3 px-3 py-2', !on && 'bg-muted/30')}>
                  <Switch id={`ob-wd-${w}`} checked={on} aria-label={`${WEEKDAY_NAMES_DE[w]} ist Arbeitstag`}
                    onCheckedChange={(c) => setTarget(w, c ? DEFAULT_SETTINGS.weeklyTargetMinutes[w] || 480 : 0)} />
                  <Label htmlFor={`ob-wd-${w}`} className={cn('w-28', !on && 'text-muted-foreground')}>{WEEKDAY_NAMES_DE[w]}</Label>
                  <DurationInput aria-label={`Soll ${WEEKDAY_NAMES_DE[w]}`} value={v.weeklyTargetMinutes[w]} disabled={!on}
                    onChange={(m) => setTarget(w, Math.min(1440, Math.max(0, m ?? 0)))} />
                  <span className="text-xs text-muted-foreground">Stunden:Minuten</span>
                </div>
              );
            })}
          </div>
          <p className="text-[13px] text-muted-foreground">
            Wochensumme: <span className="font-semibold tabular-nums text-foreground">{formatMinutes(total)} h</span>.
            Standardzeiten für Beginn und Ende können Sie später unter Einstellungen → Arbeitszeit ergänzen.
          </p>
          {stepError && <p className="text-xs text-danger">{stepError}</p>}
        </div>
      )}

      {step === 3 && (
        <ul className="space-y-3 text-sm">
          <li className="flex gap-3">
            <PencilLine className="mt-0.5 size-5 shrink-0 text-accent-text" />
            <span><strong>Zeiten eintragen:</strong> Unter „Erfassen“ wählen Sie den Tag und tragen Arbeitsbeginn, Arbeitsende und Pause ein.
              Anwesenheit, Netto- und Differenzzeit sehen Sie sofort. Mehrere Intervalle pro Tag und Arbeit über Mitternacht sind möglich.
              Urlaub, Krankenstand, Arztbesuch und Zeitausgleich wählen Sie als Abwesenheit.</span>
          </li>
          <li className="flex gap-3">
            <CalendarDays className="mt-0.5 size-5 shrink-0 text-accent-text" />
            <span><strong>Überblick:</strong> Im Kalender und in der Monatsübersicht erkennen Sie fehlende Einträge, Urlaub und Überstunden.
              Ein Klick auf einen Tag öffnet ihn zur Bearbeitung. Das Dashboard zeigt Ihre Wochen-, Monats- und Jahreswerte.</span>
          </li>
          <li className="flex gap-3">
            <FileSpreadsheet className="mt-0.5 size-5 shrink-0 text-accent-text" />
            <span><strong>Excel-Export:</strong> Unter „Export &amp; Import“ laden Sie Monat, Jahr oder Zeitraum als Excel-Datei in der Vorlage herunter.
              Bisherige Excel-Aufzeichnungen können Sie dort auch importieren.</span>
          </li>
        </ul>
      )}
    </Dialog>
  );
}
