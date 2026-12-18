/**
 * /api/export – Excel-Export in die Originalvorlage (ein Blatt pro Monat).
 *
 *   GET /?mode=month&year=2026&month=3   -> Arbeitszeitaufzeichnung_2026-03.xlsx
 *   GET /?mode=year&year=2026            -> Arbeitszeitaufzeichnung_2026.xlsx
 *   GET /?mode=range&from=…&to=…         -> Arbeitszeitaufzeichnung_2026-01-01_bis_2026-03-31.xlsx
 *   GET /?mode=all                       -> Arbeitszeitaufzeichnung_gesamt.xlsx
 *
 * Zugriff ausschließlich auf eigene Daten (req.user.id). requireAuth wird in app.ts vorgeschaltet.
 */
import { Router } from 'express';
import { buildDaySummaries, todayInTimeZone } from '@azb/shared';
import { listDayRecords } from '../services/days';
import { getUserSettings } from '../services/settings';
import { audit } from '../services/audit';
import { Errors } from '../errors';
import { z } from 'zod';
import { generateCustomExport, generateExport } from '../excel/bridge';
import { getTemplate, getTemplateFile } from '../services/templates';
import { contentDisposition, exportQuerySchema, resolveExportRange, summariesToMonths } from '../excel/mapping';

export const exportRouter = Router();

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

exportRouter.get('/', async (req, res) => {
  const parsed = exportQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    throw Errors.validation('Ungültige Export-Parameter (mode=month|year|range|all).', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const q = parsed.data;
  const userId = req.user!.id;

  const settings = await getUserSettings(userId);
  let records;
  let range;
  if (q.mode === 'all') {
    records = await listDayRecords(userId);
    range = resolveExportRange(q, records.map((r) => r.date));
  } else {
    range = resolveExportRange(q);
    records = await listDayRecords(userId, range.from, range.to);
  }

  const today = todayInTimeZone(settings.timezone);
  const summaries = buildDaySummaries(range.from, range.to, records, settings, today);
  const months = summariesToMonths(summaries);
  const templateId = z.string().uuid('Ungültige Vorlage.').optional().parse(
    typeof req.query.templateId === 'string' && req.query.templateId ? req.query.templateId : undefined,
  );
  let buffer: Buffer;
  if (templateId) {
    const tpl = await getTemplate(userId, templateId);
    if (!tpl.mapping) throw Errors.validation('Für diese Vorlage ist noch keine Zuordnung gespeichert.');
    const summaryByDate = new Map(summaries.map((s) => [s.date, s]));
    buffer = await generateCustomExport({
      template: await getTemplateFile(userId, templateId),
      mapping: tpl.mapping,
      employeeName: settings.employeeName ?? '',
      months: months.map((m) => ({
        ...m,
        days: m.days.map((d) => ({
          ...d,
          targetMinutes: summaryByDate.get(d.date)?.calc.targetMinutes ?? 0,
          diffMinutes: summaryByDate.get(d.date)?.calc.diffMinutes ?? 0,
        })),
      })),
    });
  } else {
    buffer = await generateExport({ employeeName: settings.employeeName ?? '', months });
  }

  // Keine Datumswerte im Audit-Log (Datenschutz) – nur Modus und Blattanzahl
  await audit(req, 'export', undefined, { mode: range.mode, sheets: months.length, custom: !!templateId });

  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', contentDisposition(range.fileName));
  res.setHeader('Content-Length', String(buffer.length));
  res.setHeader('Cache-Control', 'no-store');
  res.end(buffer);
});
