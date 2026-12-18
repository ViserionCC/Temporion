/**
 * Excel-Modul (Vertrag: docs/ARCHITECTURE.md, Abschnitt 8; Details: docs/EXCEL.md).
 *
 * Die Router werden in app.ts direkt aus routes/export.ts bzw. routes/import.ts eingebunden;
 * hier zusätzlich re-exportiert, damit das Modul eine einheitliche Schnittstelle hat.
 */
export {
  generateExport,
  parseImport,
  EXCEL_TIMEOUT_MS,
  type ExcelExportInput,
  type ExcelExportMonth,
  type ExcelExportDay,
  type ExcelBridgeOptions,
  type ImportedDay,
  type ParsedImport,
} from './bridge';
export {
  summariesToMonths,
  toExportDay,
  resolveExportRange,
  exportQuerySchema,
  contentDisposition,
  MAX_EXPORT_MONTHS,
  type ExportQuery,
  type ExportRange,
} from './mapping';
export { exportRouter } from '../routes/export';
export { importRouter } from '../routes/import';
