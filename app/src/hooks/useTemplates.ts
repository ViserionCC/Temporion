import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

export const CUSTOM_FIELDS = [
  'date', 'weekday', 'start1', 'end1', 'start2', 'end2', 'start3', 'end3', 'breakMinutes', 'netHours', 'netTime',
  'actualHours', 'targetHours', 'diffHours', 'absence', 'holiday', 'note',
] as const;
export type CustomField = (typeof CUSTOM_FIELDS)[number];

export const FIELD_LABELS: Record<CustomField, string> = {
  date: 'Datum',
  weekday: 'Wochentag (Mo–So)',
  start1: 'Arbeitsbeginn 1',
  end1: 'Arbeitsende 1',
  start2: 'Arbeitsbeginn 2',
  end2: 'Arbeitsende 2',
  start3: 'Arbeitsbeginn 3',
  end3: 'Arbeitsende 3',
  breakMinutes: 'Pause (Minuten)',
  netHours: 'Netto-Arbeitszeit (Dezimalstunden)',
  netTime: 'Netto-Arbeitszeit (h:mm)',
  actualHours: 'Ist-Stunden (Dezimal, inkl. Gutschrift)',
  targetHours: 'Sollstunden (Dezimal)',
  diffHours: 'Differenz (Dezimalstunden)',
  absence: 'Abwesenheit (Text)',
  holiday: 'Feiertag (Name)',
  note: 'Bemerkung',
};

export type HeaderKind = 'employeeName' | 'monthLabel' | 'year' | 'periodLabel' | 'text';
export const HEADER_LABELS: Record<HeaderKind, string> = {
  employeeName: 'Name',
  monthLabel: 'Monat (z. B. März 2026)',
  year: 'Jahr',
  periodLabel: 'Zeitraum',
  text: 'Fester Text',
};

export interface TemplateMapping {
  sheetName: string;
  layout: 'sheetPerMonth' | 'continuous';
  firstRow: number;
  includeEmptyDays?: boolean;
  columns: Partial<Record<CustomField, string>>;
  headerCells: { cell: string; kind: HeaderKind; text?: string }[];
}

export interface TemplateSummary {
  id: string;
  name: string;
  hasMapping: boolean;
  updatedAt: string;
  /** null = für alle Unternehmen */
  organizationId: number | null;
}
export interface TemplateDetail extends TemplateSummary {
  mapping: TemplateMapping | null;
}
export interface TemplatePreview {
  sheets: string[];
  sheet: string;
  maxRow: number;
  maxCol: number;
  columns: string[];
  grid: string[][];
}

const KEY = ['templates'] as const;
const ADMIN_KEY = ['admin', 'templates'] as const;

/** Für Benutzer: fertig zugeordnete Vorlagen für alle und die des eigenen Unternehmens (nur Auswahl im Export). */
export function useTemplates() {
  return useQuery({ queryKey: KEY, queryFn: async () => (await api<{ templates: TemplateSummary[] }>('/templates')).templates });
}

/** Verwaltung: alle Vorlagen (Organisationsadmins: nur die des eigenen Unternehmens), auch solche ohne Zuordnung. */
export function useAdminTemplates() {
  return useQuery({ queryKey: ADMIN_KEY, queryFn: async () => (await api<{ templates: TemplateSummary[] }>('/admin/templates')).templates });
}

export function useTemplate(id: string | null) {
  return useQuery({
    queryKey: [...ADMIN_KEY, id],
    enabled: !!id,
    queryFn: async () => (await api<{ template: TemplateDetail }>(`/admin/templates/${id}`)).template,
  });
}

export function useTemplatePreview(id: string | null, sheet: string | undefined) {
  return useQuery({
    queryKey: [...ADMIN_KEY, id, 'preview', sheet ?? ''],
    enabled: !!id,
    queryFn: () => api<TemplatePreview>(`/admin/templates/${id}/preview`, { query: { sheet } }),
  });
}

export function useUploadTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (p: { file: File; name: string; organizationId: number | null }) => {
      const fd = new FormData();
      fd.append('name', p.name);
      if (p.organizationId !== null) fd.append('organizationId', String(p.organizationId));
      fd.append('file', p.file);
      return (await api<{ template: TemplateDetail }>('/admin/templates', { method: 'POST', body: fd })).template;
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ADMIN_KEY }); void qc.invalidateQueries({ queryKey: KEY }); },
  });
}

export function useUpdateTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (p: { id: string; name?: string; mapping?: TemplateMapping }) => {
      const { id, ...body } = p;
      return (await api<{ template: TemplateDetail }>(`/admin/templates/${id}`, { method: 'PUT', body })).template;
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ADMIN_KEY }); void qc.invalidateQueries({ queryKey: KEY }); },
  });
}

export function useDeleteTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/admin/templates/${id}`, { method: 'DELETE' }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ADMIN_KEY }); void qc.invalidateQueries({ queryKey: KEY }); },
  });
}
