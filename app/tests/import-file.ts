/** Erzeugte Importdatei (März 2026, alle Werktage) – die persönlichen Alt-Dateien liegen nicht im Repository. */
import { resolve } from 'node:path';
import { buildDaySummaries, DEFAULT_SETTINGS, type DayRecord } from '@azb/shared';
import { generateExport } from '../src/server/excel/bridge';
import { summariesToMonths } from '../src/server/excel/mapping';

export const ROOT_DIR = resolve(import.meta.dirname, '../..');
/** Persönliche Alt-Datei; Tests dagegen laufen nur, wenn sie vorhanden ist. */
export const OLD_FILE_2026 = resolve(ROOT_DIR, 'Arbeitszeiten_2026.xlsx');

export async function createImportFile(): Promise<Buffer> {
  const records: DayRecord[] = [];
  for (let d = 1; d <= 31; d++) {
    const date = `2026-03-${String(d).padStart(2, '0')}`;
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    records.push({
      date, intervals: [{ start: '08:00', end: '12:00' }, { start: '12:30', end: '16:30' }],
      breakMode: 'none', breaks: [], breakMinutes: 0, note: '', absence: null, updatedAt: '2026-04-01T00:00:00.000Z',
    });
  }
  const summaries = buildDaySummaries('2026-03-01', '2026-03-31', records, DEFAULT_SETTINGS, '2026-12-14');
  return generateExport({ employeeName: 'Test Person', months: summariesToMonths(summaries) }, {
    pythonBin: process.env.PYTHON_BIN || 'python3',
    templatePath: resolve(ROOT_DIR, 'excel/templates/Arbeitszeitaufzeichnung_Vorlage.xlsx'),
    excelDir: resolve(ROOT_DIR, 'excel'),
  });
}
