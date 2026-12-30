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
import { Hono } from 'hono';
import { buildDaySummaries, todayInTimeZone } from '@azb/shared';
import { listDayRecords } from '../services/days';
import { getUserSettings } from '../services/settings';
import { audit } from '../services/audit';
import { Errors } from '../errors';
import type { AppEnv } from '../http/ctx';
import { ctxOf, userOf } from '../http/helpers';
import { z } from 'zod';
import { generateCustomExport, generateExport } from '../excel/bridge';
import { exportScope, getTemplate, getTemplateFile } from '../services/templates';
import { contentDisposition, exportQuerySchema, resolveExportRange, summariesToMonths } from '../excel/mapping';

export const exportRouter = new Hono<AppEnv>();

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

exportRouter.get('/', async (c) => {
  const query = c.req.query();
  const parsed = exportQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw Errors.validation('Ungültige Export-Parameter (mode=month|year|range|all).', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const q = parsed.data;
  const userId = userOf(c).id;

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
    query.templateId ? query.templateId : undefined,
  );
  let buffer: Buffer;
  if (templateId) {
    const scope = exportScope(userOf(c)); // nur gemeinsame Vorlagen und die des eigenen Unternehmens
    const tpl = await getTemplate(templateId, scope);
    if (!tpl.mapping) throw Errors.validation('Für diese Vorlage ist noch keine Zuordnung gespeichert.');
    const summaryByDate = new Map(summaries.map((s) => [s.date, s]));
    buffer = await generateCustomExport({
      template: await getTemplateFile(templateId, scope),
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
  await audit(ctxOf(c), 'export', undefined, { mode: range.mode, sheets: months.length, custom: !!templateId });

  return c.body(new Uint8Array(buffer), 200, {
    'Content-Type': XLSX_MIME,
    'Content-Disposition': contentDisposition(range.fileName),
    'Content-Length': String(buffer.length),
    'Cache-Control': 'no-store',
  });
});
