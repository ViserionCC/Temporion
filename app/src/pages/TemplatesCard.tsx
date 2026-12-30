import { useEffect, useRef, useState } from 'react';
import { Download, FileSpreadsheet, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useOrganizations } from '@/hooks/useAdmin';
import { useAuth } from '@/providers/AuthProvider';
import { apiDownload, errorMessage, saveBlob } from '@/lib/api';
import {
  CUSTOM_FIELDS, FIELD_LABELS, HEADER_LABELS,
  useAdminTemplates, useDeleteTemplate, useTemplate, useTemplatePreview, useUpdateTemplate, useUploadTemplate,
  type CustomField, type HeaderKind, type TemplateMapping,
} from '@/hooks/useTemplates';

const NONE = '-';
const ALL = 'alle';
const MAX_FILE = 5 * 1024 * 1024;

function colLetters(n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < Math.min(Math.max(n, 12), 52); i++) {
    out.push(i < 26 ? String.fromCharCode(65 + i) : `A${String.fromCharCode(65 + i - 26)}`);
  }
  return out;
}

const emptyMapping = (sheet: string): TemplateMapping => ({
  sheetName: sheet, layout: 'sheetPerMonth', firstRow: 2, includeEmptyDays: true, columns: {}, headerCells: [],
});

export function TemplatesCard() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const { data: organizations } = useOrganizations(isAdmin);
  const [target, setTarget] = useState(ALL); // nur Systemadministratoren wählen, für wen die Vorlage gilt
  const { data: templates } = useAdminTemplates();
  const orgName = (id: number | null) => (id === null ? 'Alle Unternehmen' : organizations?.find((o) => o.id === id)?.name ?? 'Unternehmen');
  const upload = useUploadTemplate();
  const del = useDeleteTemplate();
  const fileRef = useRef<HTMLInputElement>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<{ id: string; name: string } | null>(null);
  const [dl, setDl] = useState(false);

  const downloadDefault = async () => {
    setDl(true);
    try {
      const { blob, filename } = await apiDownload('/admin/templates/default/file', undefined, 'Arbeitszeitaufzeichnung_Vorlage.xlsx');
      saveBlob(blob, filename);
    } catch (e) {
      toast.error('Download fehlgeschlagen', { description: errorMessage(e) });
    } finally {
      setDl(false);
    }
  };

  const onPick = (f: File | undefined) => {
    if (!f) return;
    if (!/\.xlsx$/i.test(f.name)) return void toast.error('Nur .xlsx-Dateien sind erlaubt.');
    if (f.size > MAX_FILE) return void toast.error('Die Datei ist zu groß (max. 5 MB).');
    upload.mutate(
      { file: f, name: f.name.replace(/\.xlsx$/i, ''), organizationId: isAdmin && target !== ALL ? Number(target) : null },
      {
        onSuccess: (t) => { toast.success('Vorlage hochgeladen', { description: 'Legen Sie jetzt fest, wo welche Daten eingetragen werden.' }); setEditId(t.id); },
        onError: (e) => toast.error('Upload fehlgeschlagen', { description: errorMessage(e) }),
      },
    );
    if (fileRef.current) fileRef.current.value = '';
  };

  return (
    <>
      <Card>
        <CardHeader
          title={isAdmin ? 'Excel-Vorlagen' : 'Excel-Vorlagen Ihres Unternehmens'}
          description="Die Standardvorlage ist immer verfügbar. Laden Sie zusätzlich eigene .xlsx-Vorlagen hoch und legen Sie fest, in welche Zellen Datum, Zeiten, Pausen und Bemerkungen eingetragen werden. Benutzer des jeweiligen Unternehmens können fertig zugeordnete Vorlagen im Export auswählen, aber nicht ändern. Die Originaldatei bleibt unverändert, jeder Export erzeugt eine neue Datei."
        />
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
            <FileSpreadsheet className="size-4 text-accent-text" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">Standardvorlage (Arbeitszeitaufzeichnung)</p>
              <p className="text-xs text-muted-foreground">Fest zugeordnet, wird für den Export ohne Auswahl verwendet.</p>
            </div>
            <Badge variant="info">Mitgeliefert</Badge>
            <Button size="sm" variant="secondary" loading={dl} onClick={downloadDefault}><Download /> Original</Button>
          </div>
          {templates && templates.length === 0 && <p className="text-[13px] text-muted-foreground">Noch keine weiteren Vorlagen.</p>}
          {templates?.map((t) => (
            <div key={t.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border px-3 py-2.5">
              <FileSpreadsheet className="size-4 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{t.name}</span>
              {isAdmin && <Badge variant="outline">{orgName(t.organizationId)}</Badge>}
              {t.hasMapping ? <Badge variant="success">Zuordnung gespeichert</Badge> : <Badge variant="warning">Zuordnung fehlt</Badge>}
              <Button size="sm" variant="secondary" onClick={() => setEditId(editId === t.id ? null : t.id)}><Pencil /> Zuordnung</Button>
              <Button size="sm" variant="danger-ghost" aria-label={`${t.name} löschen`} onClick={() => setToDelete({ id: t.id, name: t.name })}><Trash2 /></Button>
            </div>
          ))}
          {editId && <MappingEditor key={editId} id={editId} onClose={() => setEditId(null)} />}
        </CardContent>
        <CardFooter className="flex-wrap gap-2">
          {isAdmin && !!organizations?.length && (
            <Select className="w-56" aria-label="Neue Vorlage gilt für" value={target} onValueChange={setTarget}
              options={[{ value: ALL, label: 'Für alle Unternehmen' }, ...organizations.map((o) => ({ value: String(o.id), label: `Für ${o.name}` }))]} />
          )}
          <input ref={fileRef} type="file" accept=".xlsx" className="hidden" onChange={(e) => onPick(e.target.files?.[0])} />
          <Button variant="secondary" loading={upload.isPending} onClick={() => fileRef.current?.click()}><Upload /> Vorlage hochladen (.xlsx)</Button>
        </CardFooter>
      </Card>
      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Vorlage löschen?"
        description={toDelete ? `„${toDelete.name}“ und ihre Zuordnung werden unwiderruflich gelöscht.` : ''}
        confirmLabel="Löschen"
        destructive
        loading={del.isPending}
        onConfirm={() => { if (toDelete) del.mutate(toDelete.id, {
          onSuccess: () => { if (editId === toDelete.id) setEditId(null); setToDelete(null); toast.success('Vorlage gelöscht'); },
          onError: (e) => toast.error('Löschen fehlgeschlagen', { description: errorMessage(e) }),
        }); }}
      />
    </>
  );
}

function MappingEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: tpl } = useTemplate(id);
  const [sheet, setSheet] = useState<string | undefined>(undefined);
  const { data: preview, error: previewError } = useTemplatePreview(id, sheet);
  const update = useUpdateTemplate();
  const [name, setName] = useState('');
  const [m, setM] = useState<TemplateMapping | null>(null);

  useEffect(() => {
    if (tpl && !m) {
      setName(tpl.name);
      setM(tpl.mapping ?? null);
      if (tpl.mapping?.sheetName) setSheet(tpl.mapping.sheetName);
    }
  }, [tpl, m]);
  useEffect(() => {
    if (preview && !m && tpl) setM(emptyMapping(preview.sheet));
  }, [preview, m, tpl]);

  if (previewError) return <Alert variant="danger" title="Vorschau nicht möglich">{errorMessage(previewError)}</Alert>;
  if (!tpl || !preview || !m) return <p className="text-sm text-muted-foreground">Lade Vorlage …</p>;

  const letters = colLetters(preview.maxCol);
  const used = (field: CustomField) => m.columns[field] ?? NONE;
  const setCol = (field: CustomField, col: string) =>
    setM((cur) => {
      if (!cur) return cur;
      const columns = { ...cur.columns };
      if (col === NONE) delete columns[field];
      else columns[field] = col;
      return { ...cur, columns };
    });
  const dupes = Object.values(m.columns).filter((c, i, a) => a.indexOf(c) !== i);
  const hasData = Object.keys(m.columns).length > 0;
  const cellRe = /^[A-Z]{1,3}[1-9][0-9]{0,5}$/;
  const headerBad = m.headerCells.some((h) => !cellRe.test(h.cell.trim().toUpperCase()));
  const valid = hasData && dupes.length === 0 && !headerBad && m.firstRow >= 1 && m.firstRow <= 100000 && name.trim().length > 0;

  const save = () =>
    update.mutate(
      {
        id,
        name: name.trim(),
        mapping: { ...m, sheetName: preview.sheet, headerCells: m.headerCells.map((h) => ({ ...h, cell: h.cell.trim().toUpperCase() })) },
      },
      {
        onSuccess: () => { toast.success('Zuordnung gespeichert'); onClose(); },
        onError: (e) => toast.error('Speichern fehlgeschlagen', { description: errorMessage(e) }),
      },
    );

  return (
    <div className="space-y-5 rounded-lg border border-border bg-muted/30 p-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name der Vorlage" htmlFor="tpl-name"><Input id="tpl-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Tabellenblatt der Vorlage" htmlFor="tpl-sheet">
          <Select id="tpl-sheet" value={preview.sheet} onValueChange={(v) => { setSheet(v); setM({ ...m, sheetName: v }); }}
            options={preview.sheets.map((s) => ({ value: s, label: s }))} />
        </Field>
      </div>

      <div>
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">Vorschau (erste {preview.grid.length} Zeilen, Zeile = Nummer links)</p>
        <div className="max-h-72 overflow-auto rounded-md border border-border bg-surface text-xs">
          <table className="w-full border-collapse">
            <thead className="sticky top-0 bg-muted">
              <tr>
                <th className="w-8 border-b border-r border-border px-1 py-1" />
                {preview.columns.map((c) => <th key={c} className="border-b border-r border-border px-2 py-1 font-semibold">{c}</th>)}
              </tr>
            </thead>
            <tbody>
              {preview.grid.map((row, ri) => (
                <tr key={ri} className={ri + 1 === m.firstRow ? 'bg-accent-soft' : undefined}>
                  <th className="border-b border-r border-border bg-muted px-1 py-0.5 text-right font-medium text-muted-foreground">{ri + 1}</th>
                  {row.map((cell, ci) => <td key={ci} className="max-w-32 truncate border-b border-r border-border px-2 py-0.5">{cell}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Aufbau" htmlFor="tpl-layout">
          <Segmented<TemplateMapping['layout']>
            aria-label="Aufbau" value={m.layout} onChange={(v) => setM({ ...m, layout: v })}
            options={[{ value: 'sheetPerMonth', label: 'Ein Blatt je Monat' }, { value: 'continuous', label: 'Fortlaufend' }]}
          />
        </Field>
        <Field label="Erste Datenzeile" htmlFor="tpl-first" hint={m.layout === 'sheetPerMonth' ? 'Tag 1 des Monats steht in dieser Zeile, Tag 2 darunter usw.' : 'Jeder Tag des Zeitraums bekommt eine Zeile ab hier.'}>
          <Input id="tpl-first" type="number" min={1} max={100000} className="w-28" value={m.firstRow}
            onChange={(e) => setM({ ...m, firstRow: Number(e.target.value) })} />
        </Field>
      </div>
      {m.layout === 'continuous' && (
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={m.includeEmptyDays !== false} onCheckedChange={(v) => setM({ ...m, includeEmptyDays: v })} />
          Auch Tage ohne Eintrag ausgeben (sonst nur erfasste Tage und Feiertage)
        </label>
      )}

      <div>
        <p className="mb-2 text-sm font-medium">Welche Daten kommen in welche Spalte?</p>
        <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
          {CUSTOM_FIELDS.map((f) => (
            <div key={f} className="flex items-center justify-between gap-2">
              <span className="text-[13px]">{FIELD_LABELS[f]}</span>
              <Select className="w-24 shrink-0" aria-label={FIELD_LABELS[f]} value={used(f)} onValueChange={(v) => setCol(f, v)}
                options={[{ value: NONE, label: '– keine –' }, ...letters.map((l) => ({ value: l, label: `Spalte ${l}` }))]} />
            </div>
          ))}
        </div>
        {dupes.length > 0 && <p className="mt-2 text-xs text-danger">Jede Spalte darf nur einem Feld zugeordnet werden.</p>}
        {!hasData && <p className="mt-2 text-xs text-muted-foreground">Wählen Sie mindestens ein Feld.</p>}
      </div>

      <div>
        <p className="mb-2 text-sm font-medium">Einzelne Zellen (z. B. Name oder Monat im Kopf)</p>
        <div className="space-y-2">
          {m.headerCells.map((h, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Input aria-label="Zelle" className="w-24" placeholder="z. B. G1" value={h.cell} maxLength={9}
                aria-invalid={!cellRe.test(h.cell.trim().toUpperCase())}
                onChange={(e) => setM({ ...m, headerCells: m.headerCells.map((x, j) => (j === i ? { ...x, cell: e.target.value } : x)) })} />
              <Select className="w-56" aria-label="Inhalt" value={h.kind}
                onValueChange={(v) => setM({ ...m, headerCells: m.headerCells.map((x, j) => (j === i ? { ...x, kind: v as HeaderKind } : x)) })}
                options={(Object.keys(HEADER_LABELS) as HeaderKind[]).map((k) => ({ value: k, label: HEADER_LABELS[k] }))} />
              {h.kind === 'text' && (
                <Input aria-label="Text" className="w-48" maxLength={200} value={h.text ?? ''}
                  onChange={(e) => setM({ ...m, headerCells: m.headerCells.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
              )}
              <Button size="sm" variant="danger-ghost" aria-label="Zelle entfernen" onClick={() => setM({ ...m, headerCells: m.headerCells.filter((_, j) => j !== i) })}><Trash2 /></Button>
            </div>
          ))}
          <Button size="sm" variant="ghost" onClick={() => setM({ ...m, headerCells: [...m.headerCells, { cell: '', kind: 'employeeName' }] })}><Plus /> Zelle hinzufügen</Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button onClick={save} loading={update.isPending} disabled={!valid}>Zuordnung speichern</Button>
        <Button variant="ghost" onClick={onClose}>Abbrechen</Button>
      </div>
    </div>
  );
}
