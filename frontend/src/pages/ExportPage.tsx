import { useMemo, useRef, useState } from 'react';
import { Download, FileSpreadsheet, FileUp, Upload } from 'lucide-react';
import { toast } from 'sonner';
import {
  ABSENCE_LABELS, computeDay, formatDateDE, formatMinutes, MONTH_NAMES_DE, targetForDate, todayInTimeZone,
  WEEKDAY_SHORT_DE, weekdayOf, diffDays,
} from '@azb/shared';
import type { ExportMode, ImportPreview, ISODate } from '@azb/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Segmented } from '@/components/ui/segmented';
import { DateInput } from '@/components/ui/date-input';
import { Switch } from '@/components/ui/switch';
import { PageHeader } from '@/components/ui/page-header';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useExport, useImportCommit, useImportPreview, type ImportResult } from '@/hooks/useImportExport';
import { useSettings } from '@/hooks/useSettings';
import { useTemplates } from '@/hooks/useTemplates';
import { TemplatesCard } from './TemplatesCard';
import { ApiError, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';

const MAX_FILE = 5 * 1024 * 1024;

export function ExportPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Export & Import" description="Excel-Export im Format der Originalvorlage und Import bestehender Aufzeichnungen." />
      <ExportCard />
      <TemplatesCard />
      <ImportCard />
    </div>
  );
}

function ExportCard() {
  const { data: settings } = useSettings();
  const today = todayInTimeZone(settings?.timezone);
  const ty = Number(today.slice(0, 4));
  const [mode, setMode] = useState<ExportMode>('month');
  const [year, setYear] = useState(ty);
  const [month, setMonth] = useState(Number(today.slice(5, 7)));
  const [from, setFrom] = useState<ISODate | null>(`${ty}-01-01`);
  const [to, setTo] = useState<ISODate | null>(today);
  const exp = useExport();
  const { data: templates } = useTemplates();
  const [templateId, setTemplateId] = useState('standard');
  const usable = templates?.filter((t) => t.hasMapping) ?? [];
  const activeTemplate = usable.some((t) => t.id === templateId) ? templateId : 'standard';
  const years = Array.from({ length: 12 }, (_, i) => ty + 1 - i);

  const rangeError = mode === 'range'
    ? !from || !to ? 'Bitte Von- und Bis-Datum angeben.' : from > to ? 'Das Von-Datum muss vor dem Bis-Datum liegen.' : null
    : null;

  const run = () => {
    if (rangeError) return;
    exp.mutate(
      { mode, year, month, from: from ?? undefined, to: to ?? undefined, templateId: activeTemplate === 'standard' ? undefined : activeTemplate },
      {
        onSuccess: (name) => toast.success('Export erstellt', { description: name }),
        onError: (e) => toast.error('Export fehlgeschlagen', { description: errorMessage(e) }),
      },
    );
  };

  return (
    <Card>
      <CardHeader title="Excel-Export" description="Erstellt eine .xlsx-Datei; bei Jahres- und Gesamtexport mit einem Tabellenblatt je Monat." />
      <CardContent className="space-y-5">
        {usable.length > 0 && (
          <Field label="Vorlage" htmlFor="exp-template">
            <Select id="exp-template" className="w-72" value={activeTemplate} onValueChange={setTemplateId}
              options={[{ value: 'standard', label: 'Standardvorlage (Arbeitszeitaufzeichnung)' }, ...usable.map((t) => ({ value: t.id, label: t.name }))]} />
          </Field>
        )}
        <Segmented<ExportMode>
          aria-label="Exportzeitraum"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'month', label: 'Monat' },
            { value: 'year', label: 'Jahr' },
            { value: 'range', label: 'Zeitraum' },
            { value: 'all', label: 'Gesamt' },
          ]}
        />
        <div className="flex flex-wrap items-end gap-4">
          {mode === 'month' && (
            <Field label="Monat" htmlFor="exp-month">
              <Select id="exp-month" className="w-40" value={String(month)} onValueChange={(v) => setMonth(Number(v))}
                options={MONTH_NAMES_DE.map((n, i) => ({ value: String(i + 1), label: n }))} />
            </Field>
          )}
          {(mode === 'month' || mode === 'year') && (
            <Field label="Jahr" htmlFor="exp-year">
              <Select id="exp-year" className="w-28" value={String(year)} onValueChange={(v) => setYear(Number(v))}
                options={years.map((y) => ({ value: String(y), label: String(y) }))} />
            </Field>
          )}
          {mode === 'range' && (
            <>
              <Field label="Von" htmlFor="exp-from"><DateInput id="exp-from" value={from} onChange={setFrom} /></Field>
              <Field label="Bis" htmlFor="exp-to"><DateInput id="exp-to" value={to} onChange={setTo} /></Field>
              {from && to && from <= to && (
                <p className="pb-2 text-[13px] text-muted-foreground">{diffDays(from, to) + 1} Tage</p>
              )}
            </>
          )}
          {mode === 'all' && <p className="text-[13px] text-muted-foreground">Exportiert alle erfassten Tage.</p>}
        </div>
        {rangeError && <p className="text-xs text-danger">{rangeError}</p>}
        {exp.error && <Alert variant="danger" title="Export fehlgeschlagen">{errorMessage(exp.error)}</Alert>}
      </CardContent>
      <CardFooter>
        <Button onClick={run} loading={exp.isPending} disabled={!!rangeError}>
          <Download /> {exp.isPending ? 'Export wird erstellt …' : 'Excel herunterladen'}
        </Button>
      </CardFooter>
    </Card>
  );
}

function ImportCard() {
  const { data: settings } = useSettings();
  const preview = useImportPreview();
  const commit = useImportCommit();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [data, setData] = useState<ImportPreview | null>(null);
  const [selected, setSelected] = useState<Set<ISODate>>(new Set());
  const [overwrite, setOverwrite] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);

  const reset = () => {
    setFile(null);
    setData(null);
    setSelected(new Set());
    setResult(null);
    setFileError(null);
    preview.reset();
    if (fileRef.current) fileRef.current.value = '';
  };

  const pick = (f: File | null) => {
    setResult(null);
    setData(null);
    setFileError(null);
    setFile(f);
    if (!f) return;
    if (!/\.xlsx$/i.test(f.name)) setFileError('Bitte eine Excel-Datei im Format .xlsx auswählen.');
    else if (f.size > MAX_FILE) setFileError('Die Datei ist größer als 5 MB.');
  };

  const upload = () => {
    if (!file || fileError) return;
    preview.mutate(file, {
      onSuccess: (p) => {
        setData(p);
        setSelected(new Set(p.days.filter((d) => !d.exists).map((d) => d.date)));
        if (!p.days.length) toast.info('In der Datei wurden keine Tage gefunden.');
      },
    });
  };

  const rows = data?.days ?? [];
  const existingCount = rows.filter((d) => d.exists).length;
  const effective = rows.filter((d) => selected.has(d.date) && (overwrite || !d.exists));

  const doCommit = async () => {
    setConfirm(false);
    try {
      const res = await commit.mutateAsync({
        days: effective.map(({ date, input }) => ({ date, input })),
        overwrite,
      });
      setResult(res);
      setData(null);
      toast.success(`${res.imported} Tage importiert`, { description: res.skipped ? `${res.skipped} übersprungen` : undefined });
    } catch (e) {
      toast.error('Import fehlgeschlagen', { description: errorMessage(e) });
    }
  };

  const allChecked = rows.length > 0 && rows.every((d) => selected.has(d.date));
  const computed = useMemo(() => {
    if (!settings) return new Map<string, ReturnType<typeof computeDay>>();
    return new Map(rows.map((d) => {
      try {
        return [d.date, computeDay(d.input, targetForDate(d.date, settings))];
      } catch {
        return [d.date, computeDay(null, 0)];
      }
    }));
  }, [rows, settings]);

  return (
    <Card>
      <CardHeader
        title="Import aus Excel"
        description="Bestehende Arbeitszeitaufzeichnungen (.xlsx, max. 5 MB) einlesen. Vor dem Übernehmen sehen Sie eine Vorschau."
      />
      <CardContent className="space-y-5">
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={fileRef}
            id="import-file"
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="sr-only"
            onChange={(e) => pick(e.target.files?.[0] ?? null)}
          />
          <Button variant="secondary" onClick={() => fileRef.current?.click()}>
            <FileUp /> Datei auswählen
          </Button>
          <span className="min-w-0 truncate text-sm text-muted-foreground">
            {file ? <><FileSpreadsheet className="mr-1 inline size-4" aria-hidden />{file.name} ({(file.size / 1024).toFixed(0)} KB)</> : 'Keine Datei ausgewählt'}
          </span>
          <Button onClick={upload} disabled={!file || !!fileError} loading={preview.isPending}>
            <Upload /> Vorschau laden
          </Button>
          {(file || data || result) && <Button variant="ghost" onClick={reset}>Zurücksetzen</Button>}
        </div>
        {fileError && <p className="text-xs text-danger">{fileError}</p>}
        {preview.error && (
          <Alert variant="danger" title="Datei konnte nicht gelesen werden">
            {errorMessage(preview.error)}
            {preview.error instanceof ApiError && preview.error.detailMessages.length > 0 && (
              <ul className="mt-1 list-disc pl-4">{preview.error.detailMessages.map((m) => <li key={m}>{m}</li>)}</ul>
            )}
          </Alert>
        )}

        {result && (
          <Alert variant={result.errors.length ? 'warning' : 'success'} title="Import abgeschlossen">
            {result.imported} Tage importiert, {result.skipped} übersprungen.
            {result.errors.length > 0 && <ul className="mt-1 list-disc pl-4">{result.errors.map((m, i) => <li key={i}>{m}</li>)}</ul>}
          </Alert>
        )}

        {data && (
          <div className="space-y-4">
            {data.warnings.length > 0 && (
              <Alert variant="warning" title={`${data.warnings.length} Hinweis${data.warnings.length === 1 ? '' : 'e'} beim Einlesen`}>
                <ul className="max-h-40 list-disc overflow-y-auto pl-4">{data.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
              </Alert>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm">
                <span className="font-medium">{rows.length}</span> Tage gefunden
                {existingCount > 0 && <>, davon <span className="font-medium text-warning">{existingCount}</span> bereits vorhanden</>}.
              </p>
              <div className="flex items-center gap-2">
                <Switch id="overwrite" checked={overwrite} onCheckedChange={(c) => {
                  setOverwrite(c);
                  if (c) setSelected(new Set(rows.map((d) => d.date)));
                  else setSelected(new Set(rows.filter((d) => !d.exists).map((d) => d.date)));
                }} />
                <Label htmlFor="overwrite">Vorhandene Tage überschreiben</Label>
              </div>
            </div>
            {rows.length > 0 && (
              <div className="max-h-[28rem] overflow-auto rounded-lg border border-border">
                <Table>
                  <THead className="sticky top-0 z-10">
                    <TR className="border-0">
                      <TH className="w-8">
                        <Checkbox
                          aria-label="Alle auswählen"
                          checked={allChecked}
                          onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((d) => d.date)) : new Set())}
                        />
                      </TH>
                      <TH>Datum</TH>
                      <TH>Arbeitszeiten</TH>
                      <TH className="text-right">Netto</TH>
                      <TH>Abwesenheit</TH>
                      <TH>Bemerkung</TH>
                      <TH>Status</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {rows.map((d) => {
                      const c = computed.get(d.date);
                      const disabled = d.exists && !overwrite;
                      return (
                        <TR key={d.date} className={cn(d.exists && 'bg-warning-soft/60', disabled && 'text-muted-foreground')}>
                          <TD>
                            <Checkbox
                              aria-label={`${formatDateDE(d.date)} übernehmen`}
                              checked={selected.has(d.date) && !disabled}
                              disabled={disabled}
                              onChange={(e) => {
                                const n = new Set(selected);
                                if (e.target.checked) n.add(d.date);
                                else n.delete(d.date);
                                setSelected(n);
                              }}
                            />
                          </TD>
                          <TD className="whitespace-nowrap tabular-nums">{WEEKDAY_SHORT_DE[weekdayOf(d.date)]}, {formatDateDE(d.date)}</TD>
                          <TD className="whitespace-nowrap tabular-nums">{d.input.intervals.map((i) => `${i.start}–${i.end}`).join(', ') || '–'}</TD>
                          <TD className="text-right tabular-nums">{c ? formatMinutes(c.netMinutes) : ''}</TD>
                          <TD>{d.input.absence ? ABSENCE_LABELS[d.input.absence.type] : ''}</TD>
                          <TD className="max-w-64 truncate" title={d.input.note}>{d.input.note}</TD>
                          <TD>{d.exists ? <Badge variant="warning">vorhanden</Badge> : <Badge variant="accent">neu</Badge>}</TD>
                        </TR>
                      );
                    })}
                  </TBody>
                </Table>
              </div>
            )}
          </div>
        )}
      </CardContent>
      {data && rows.length > 0 && (
        <CardFooter className="justify-between">
          <span className="text-[13px] text-muted-foreground">{effective.length} Tage werden übernommen</span>
          <Button onClick={() => (overwrite && effective.some((d) => d.exists) ? setConfirm(true) : void doCommit())} disabled={!effective.length} loading={commit.isPending}>
            Import übernehmen
          </Button>
        </CardFooter>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Vorhandene Tage überschreiben?"
        description={`${effective.filter((d) => d.exists).length} bereits erfasste Tage werden durch die Werte aus der Datei ersetzt.`}
        confirmLabel="Überschreiben und importieren"
        destructive
        loading={commit.isPending}
        onConfirm={doCommit}
      />
    </Card>
  );
}

export default ExportPage;
