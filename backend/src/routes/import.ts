/**
 * /api/import – Import bisheriger Excel-Aufzeichnungen (Arbeitszeiten_20xx.xlsx).
 *
 *   POST /preview  multipart "file" (.xlsx, max. 5 MB) -> ImportPreview
 *   POST /commit   { days: [{date, input}], overwrite } -> { imported, skipped, errors }
 *
 * Zugriff ausschließlich auf eigene Daten (req.user.id). requireAuth wird in app.ts vorgeschaltet.
 */
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { formatDateDE, validateDayInput, type DayInput, type ImportPreview, type ISODate } from '@azb/shared';
import { listDayRecords, upsertDay } from '../services/days';
import { audit } from '../services/audit';
import { AppError, Errors } from '../errors';
import { dayInputSchema, isoDate } from '../validation';
import { parseImport } from '../excel/bridge';

export const importRouter = Router();

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_DAYS = 3000;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMPORT_BYTES, files: 1, fields: 5, parts: 6 },
}).single('file');

function receiveFile(req: Request, res: Response): Promise<void> {
  return new Promise((resolve, reject) => {
    upload(req, res, (err: unknown) => {
      if (!err) return resolve();
      if (err instanceof multer.MulterError) {
        reject(
          Errors.validation(
            err.code === 'LIMIT_FILE_SIZE' ? 'Die Datei ist zu groß (max. 5 MB).' : 'Ungültiger Datei-Upload.',
          ),
        );
        return;
      }
      reject(err);
    });
  });
}

async function existingDates(userId: number, dates: ISODate[]): Promise<Set<ISODate>> {
  if (!dates.length) return new Set();
  const sorted = [...dates].sort();
  const records = await listDayRecords(userId, sorted[0], sorted[sorted.length - 1]);
  return new Set(records.map((r) => r.date));
}

importRouter.post('/preview', async (req, res) => {
  await receiveFile(req, res);
  const file = req.file;
  if (!file) throw Errors.validation('Bitte eine Excel-Datei (.xlsx) auswählen.');
  if (!/\.xlsx$/i.test(file.originalname ?? '')) throw Errors.validation('Nur .xlsx-Dateien können importiert werden.');
  const buf = file.buffer;
  if (!buf || buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw Errors.validation('Die Datei ist keine gültige Excel-Datei (.xlsx).');
  }

  const parsed = await parseImport(buf);
  const warnings = [...parsed.warnings];
  const valid = parsed.days.filter((d) => {
    const errs = validateDayInput(d.input);
    if (errs.length) warnings.push(`${formatDateDE(d.date)}: ${errs.join(' ')} – nicht übernommen.`);
    return errs.length === 0;
  });
  const exists = await existingDates(req.user!.id, valid.map((d) => d.date));
  const preview: ImportPreview = {
    days: valid.map((d) => ({ date: d.date, input: d.input, exists: exists.has(d.date) })),
    warnings,
  };

  await audit(req, 'import.preview', undefined, {
    days: preview.days.length,
    existing: preview.days.filter((d) => d.exists).length,
    warnings: warnings.length,
  });
  res.json(preview);
});

const commitSchema = z
  .object({
    days: z
      // exists aus der Vorschau darf mitgeschickt werden (wird ignoriert)
      .array(z.object({ date: isoDate, input: dayInputSchema, exists: z.boolean().optional() }).strict())
      .min(1, 'Keine Tage zum Importieren.')
      .max(MAX_IMPORT_DAYS, `Höchstens ${MAX_IMPORT_DAYS} Tage pro Import.`),
    overwrite: z.boolean().default(false),
  })
  .strict();

importRouter.post('/commit', async (req, res) => {
  const body = commitSchema.parse(req.body);
  const userId = req.user!.id;

  // Doppelte Datumsangaben: letzter Eintrag gewinnt; chronologisch speichern
  const byDate = new Map<ISODate, DayInput>();
  for (const d of body.days) byDate.set(d.date, d.input as DayInput);
  const dates = [...byDate.keys()].sort();
  const exists = await existingDates(userId, dates);

  let imported = 0;
  let skipped = 0;
  const errors: string[] = [];
  for (const date of dates) {
    if (!body.overwrite && exists.has(date)) {
      skipped++;
      continue;
    }
    try {
      await upsertDay(userId, date, byDate.get(date)!);
      imported++;
    } catch (err) {
      if (err instanceof AppError && err.status < 500) {
        errors.push(`${formatDateDE(date)}: ${err.message}`);
      } else {
        errors.push(`${formatDateDE(date)}: Der Tag konnte nicht gespeichert werden.`);
      }
    }
  }

  await audit(req, 'import.commit', undefined, { imported, skipped, errors: errors.length, overwrite: body.overwrite });
  res.json({ imported, skipped, errors });
});
