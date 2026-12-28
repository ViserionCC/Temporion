/**
 * Node-Brücke zum Python-Excel-Modul (excel/azb_excel).
 *
 *  - generateExport(input): startet `python excel/azb_excel/cli.py export`, übergibt JSON per stdin,
 *    Python schreibt die xlsx in ein eigenes Temp-Verzeichnis; die Datei wird gelesen und gelöscht.
 *  - parseImport(buffer):  schreibt die hochgeladene Datei in ein eigenes Temp-Verzeichnis, startet
 *    `python excel/azb_excel/cli.py import <datei>` und liefert { days, warnings }.
 *
 * Sicherheit: kein Shell-Aufruf (spawn mit Argumentliste), Timeout 60 s, stderr wird nie an den
 * Client weitergegeben (nur fachliche Meldungen mit Präfix "EXCEL_ERROR: ", die keine Daten enthalten).
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { ABSENCE_TYPES, type AbsenceType, type BreakMode, type DayInput, type ISODate, type TimeRange } from '@azb/shared';
import { getConfig } from '../config';
import { AppError } from '../errors';

export const EXCEL_TIMEOUT_MS = 60_000;
const MAX_STDOUT_BYTES = 50 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;

/** Ein Tag für den Export (Berechnungen stammen aus @azb/shared). */
export interface ExcelExportDay {
  date: ISODate;
  /** Eintrag vorhanden? false = nur Wochentag (und ggf. Feiertag) ausgeben */
  hasRecord: boolean;
  intervals: TimeRange[];
  breakMode: BreakMode;
  breaks: TimeRange[];
  breakMinutes: number;
  /** Nettoarbeitszeit (computeDay().netMinutes) */
  netMinutes: number;
  /** Ist = Netto + Gutschrift (computeDay().actualMinutes) – wird in Spalte H ausgegeben */
  actualMinutes: number;
  absence: { type: AbsenceType; creditedMinutes: number; note: string } | null;
  note: string;
  /** Name des gesetzlichen Feiertags (publicHolidayName) oder null */
  holidayName: string | null;
}

export interface ExcelExportMonth {
  year: number;
  month: number; // 1..12
  days: ExcelExportDay[];
}

export interface ExcelExportInput {
  employeeName: string;
  months: ExcelExportMonth[];
}

export interface ImportedDay {
  date: ISODate;
  input: DayInput;
}

export interface ParsedImport {
  days: ImportedDay[];
  warnings: string[];
}

export interface ExcelBridgeOptions {
  pythonBin?: string;
  templatePath?: string;
  /** Verzeichnis excel/ (enthält azb_excel/cli.py) */
  excelDir?: string;
  timeoutMs?: number;
  /** Basisverzeichnis für das eigene Temp-Unterverzeichnis (Standard: os.tmpdir()) */
  tmpRoot?: string;
}

interface ResolvedOptions {
  pythonBin: string;
  templatePath: string;
  excelDir: string;
  timeoutMs: number;
  tmpRoot: string;
}

function resolveOptions(opts: ExcelBridgeOptions = {}): ResolvedOptions {
  const need = !opts.pythonBin || !opts.templatePath || !opts.excelDir;
  const cfg = need ? getConfig() : null;
  return {
    pythonBin: opts.pythonBin ?? cfg!.PYTHON_BIN,
    templatePath: resolve(opts.templatePath ?? cfg!.templatePath),
    excelDir: resolve(opts.excelDir ?? join(cfg!.projectRoot, 'excel')),
    timeoutMs: opts.timeoutMs ?? EXCEL_TIMEOUT_MS,
    tmpRoot: opts.tmpRoot ?? tmpdir(),
  };
}

interface PythonResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

/** Startet das Python-CLI ohne Shell. */
function runPython(opts: ResolvedOptions, args: string[], stdin?: string): Promise<PythonResult> {
  return new Promise((resolvePromise, reject) => {
    const script = join(opts.excelDir, 'azb_excel', 'cli.py');
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(opts.pythonBin, [script, ...args], {
        cwd: opts.excelDir,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      });
    } catch {
      reject(new AppError(500, 'INTERNAL', 'Das Excel-Modul (Python) konnte nicht gestartet werden.'));
      return;
    }
    const out: Buffer[] = [];
    let outLen = 0;
    let err = '';
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    let timedOut = false;
    const timeoutError = () => new AppError(500, 'INTERNAL', 'Die Excel-Verarbeitung hat zu lange gedauert.');
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      // Auf Prozessende warten (Dateien freigegeben), spätestens nach 5 s trotzdem abbrechen
      setTimeout(() => finish(() => reject(timeoutError())), 5000).unref();
    }, opts.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      outLen += chunk.length;
      if (outLen > MAX_STDOUT_BYTES) {
        child.kill('SIGKILL');
        finish(() => reject(new AppError(500, 'INTERNAL', 'Die Excel-Verarbeitung lieferte zu viele Daten.')));
        return;
      }
      out.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (err.length < MAX_STDERR_BYTES) err += chunk.toString('utf8');
    });
    child.on('error', () => {
      finish(() => reject(new AppError(500, 'INTERNAL', 'Das Excel-Modul (Python) ist nicht verfügbar.')));
    });
    child.on('close', (code) => {
      if (timedOut) finish(() => reject(timeoutError()));
      else finish(() => resolvePromise({ code, stdout: Buffer.concat(out), stderr: err }));
    });
    child.stdin.on('error', () => { /* Prozess beendet sich vorzeitig – Fehler kommt über close */ });
    if (stdin !== undefined) child.stdin.end(stdin, 'utf8');
    else child.stdin.end();
  });
}

/** Fachliche Meldung aus stderr (nur Zeilen mit Präfix EXCEL_ERROR – enthalten keine Benutzerdaten). */
function excelErrorMessage(stderr: string): string | null {
  const line = stderr.split(/\r?\n/).find((l) => l.startsWith('EXCEL_ERROR: '));
  return line ? line.slice('EXCEL_ERROR: '.length).trim().slice(0, 300) : null;
}

async function withTempDir<T>(tmpRoot: string, fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpRoot, 'azb-excel-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Erzeugt die Excel-Datei (befüllte Originalvorlage) und liefert sie als Buffer. */
export async function generateExport(input: ExcelExportInput, options?: ExcelBridgeOptions): Promise<Buffer> {
  const opts = resolveOptions(options);
  if (!input.months.length) throw new AppError(400, 'VALIDATION_ERROR', 'Keine Monate für den Export.');
  return withTempDir(opts.tmpRoot, async (dir) => {
    const outputPath = join(dir, 'export.xlsx');
    const payload = JSON.stringify({
      templatePath: opts.templatePath,
      outputPath,
      employeeName: input.employeeName ?? '',
      months: input.months,
    });
    const res = await runPython(opts, ['export'], payload);
    if (res.code !== 0) {
      throw new AppError(500, 'INTERNAL', 'Der Excel-Export ist fehlgeschlagen.');
    }
    const buf = await readFile(outputPath);
    if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
      throw new AppError(500, 'INTERNAL', 'Der Excel-Export ist fehlgeschlagen.');
    }
    return buf;
  });
}

const timeRangeSchema = z.object({ start: z.string(), end: z.string() });
const importOutputSchema = z.object({
  days: z.array(
    z.object({
      date: z.string(),
      input: z.object({
        intervals: z.array(timeRangeSchema),
        breakMode: z.enum(['none', 'intervals', 'duration']),
        breaks: z.array(timeRangeSchema),
        breakMinutes: z.number().int(),
        note: z.string(),
        absence: z
          .object({
            type: z.enum(ABSENCE_TYPES as [AbsenceType, ...AbsenceType[]]),
            creditedMinutes: z.number().int().nullable(),
            note: z.string(),
          })
          .nullable(),
      }),
    }),
  ),
  warnings: z.array(z.string()),
});

/** Liest eine hochgeladene Alt-Datei (oder einen eigenen Export) und liefert die erkannten Tage. */
export async function parseImport(file: Buffer, options?: ExcelBridgeOptions): Promise<ParsedImport> {
  const opts = resolveOptions(options);
  if (file.length < 4 || file[0] !== 0x50 || file[1] !== 0x4b) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Die Datei ist keine gültige Excel-Datei (.xlsx).');
  }
  return withTempDir(opts.tmpRoot, async (dir) => {
    const inputPath = join(dir, 'import.xlsx');
    await writeFile(inputPath, file, { mode: 0o600 });
    const res = await runPython(opts, ['import', inputPath]);
    if (res.code === 2) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        excelErrorMessage(res.stderr) ?? 'Die Excel-Datei konnte nicht gelesen werden.',
      );
    }
    if (res.code !== 0) {
      throw new AppError(500, 'INTERNAL', 'Die Excel-Datei konnte nicht verarbeitet werden.');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.stdout.toString('utf8'));
    } catch {
      throw new AppError(500, 'INTERNAL', 'Die Excel-Datei konnte nicht verarbeitet werden.');
    }
    const checked = importOutputSchema.safeParse(parsed);
    if (!checked.success) throw new AppError(500, 'INTERNAL', 'Die Excel-Datei konnte nicht verarbeitet werden.');
    return checked.data as ParsedImport;
  });
}

/** Zuordnung einer eigenen Vorlage (Spiegel von excel/azb_excel/custom.py). */
export const CUSTOM_FIELDS = [
  'date', 'weekday', 'start1', 'end1', 'start2', 'end2', 'start3', 'end3', 'breakMinutes', 'netHours', 'netTime',
  'actualHours', 'targetHours', 'diffHours', 'absence', 'holiday', 'note',
] as const;
export type CustomField = (typeof CUSTOM_FIELDS)[number];

export const templateMappingSchema = z
  .object({
    sheetName: z.string().max(31),
    layout: z.enum(['sheetPerMonth', 'continuous']),
    firstRow: z.number().int().min(1).max(100000),
    includeEmptyDays: z.boolean().optional(),
    columns: z.partialRecord(z.enum(CUSTOM_FIELDS), z.string().regex(/^[A-Z]{1,3}$/)),
    headerCells: z
      .array(
        z.object({
          cell: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,5}$/),
          kind: z.enum(['employeeName', 'monthLabel', 'year', 'periodLabel', 'text']),
          text: z.string().max(200).optional(),
        }),
      )
      .max(50),
  })
  .strict();
export type TemplateMapping = z.infer<typeof templateMappingSchema>;

export interface TemplateInspection {
  sheets: string[];
  sheet: string;
  maxRow: number;
  maxCol: number;
  columns: string[];
  grid: string[][];
}

const inspectionSchema = z.object({
  sheets: z.array(z.string()),
  sheet: z.string(),
  maxRow: z.number(),
  maxCol: z.number(),
  columns: z.array(z.string()),
  grid: z.array(z.array(z.string())),
});

function assertXlsx(file: Buffer): void {
  if (file.length < 4 || file[0] !== 0x50 || file[1] !== 0x4b) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Die Datei ist keine gültige Excel-Datei (.xlsx).');
  }
}

function pythonFailure(res: PythonResult, fallback: string): AppError {
  if (res.code === 2) return new AppError(400, 'VALIDATION_ERROR', excelErrorMessage(res.stderr) ?? fallback);
  return new AppError(500, 'INTERNAL', fallback);
}

/** Prüft eine hochgeladene Vorlage und liefert Blattnamen sowie einen Zellvorschau-Ausschnitt. */
export async function inspectTemplate(file: Buffer, sheet?: string, options?: ExcelBridgeOptions): Promise<TemplateInspection> {
  const opts = resolveOptions(options);
  assertXlsx(file);
  return withTempDir(opts.tmpRoot, async (dir) => {
    const inputPath = join(dir, 'template.xlsx');
    await writeFile(inputPath, file, { mode: 0o600 });
    const res = await runPython(opts, ['custom-inspect', inputPath, ...(sheet ? [sheet] : [])]);
    if (res.code !== 0) throw pythonFailure(res, 'Die Excel-Datei konnte nicht gelesen werden.');
    const checked = inspectionSchema.safeParse(JSON.parse(res.stdout.toString('utf8')));
    if (!checked.success) throw new AppError(500, 'INTERNAL', 'Die Excel-Datei konnte nicht verarbeitet werden.');
    return checked.data;
  });
}

export interface CustomExportDay extends ExcelExportDay {
  targetMinutes: number;
  diffMinutes: number;
}

/** Befüllt eine eigene Vorlage nach der Zuordnung des Benutzers. */
export async function generateCustomExport(
  input: { template: Buffer; mapping: TemplateMapping; employeeName: string; months: Array<{ year: number; month: number; days: CustomExportDay[] }> },
  options?: ExcelBridgeOptions,
): Promise<Buffer> {
  const opts = resolveOptions(options);
  assertXlsx(input.template);
  if (!input.months.length) throw new AppError(400, 'VALIDATION_ERROR', 'Keine Monate für den Export.');
  return withTempDir(opts.tmpRoot, async (dir) => {
    const templatePath = join(dir, 'template.xlsx');
    const outputPath = join(dir, 'export.xlsx');
    await writeFile(templatePath, input.template, { mode: 0o600 });
    const res = await runPython(
      opts,
      ['custom-export'],
      JSON.stringify({ templatePath, outputPath, employeeName: input.employeeName, mapping: input.mapping, months: input.months }),
    );
    if (res.code !== 0) throw pythonFailure(res, 'Der Excel-Export ist fehlgeschlagen.');
    const buf = await readFile(outputPath);
    if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new AppError(500, 'INTERNAL', 'Der Excel-Export ist fehlgeschlagen.');
    return buf;
  });
}
