import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { DayInput, ExportMode, ImportPreview, ISODate } from '@azb/shared';
import { api, apiDownload, saveBlob } from '@/lib/api';

export interface ExportParams {
  mode: ExportMode;
  year?: number;
  month?: number;
  from?: ISODate;
  to?: ISODate;
  templateId?: string;
}

export function useExport() {
  return useMutation({
    mutationFn: async (p: ExportParams) => {
      const query: Record<string, string | number | undefined> = { mode: p.mode, templateId: p.templateId };
      if (p.mode === 'month') Object.assign(query, { year: p.year, month: p.month });
      if (p.mode === 'year') Object.assign(query, { year: p.year });
      if (p.mode === 'range') Object.assign(query, { from: p.from, to: p.to });
      const { blob, filename } = await apiDownload('/export', query);
      saveBlob(blob, filename);
      return filename;
    },
  });
}

export function useImportPreview() {
  return useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return api<ImportPreview>('/import/preview', { method: 'POST', body: fd });
    },
  });
}

export interface ImportResult {
  imported: number;
  skipped: number;
  errors: string[];
}

export function useImportCommit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { days: Array<{ date: ISODate; input: DayInput }>; overwrite: boolean }) =>
      api<ImportResult>('/import/commit', { method: 'POST', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['days'] });
      void qc.invalidateQueries({ queryKey: ['day'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}
