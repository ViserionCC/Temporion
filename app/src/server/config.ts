/** Zentrale, validierte Konfiguration aus Umgebungsvariablen. Keine Zugangsdaten im Code. */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const bool = (def: boolean) =>
  z.preprocess((v) => (v === undefined || v === '' ? def : String(v).toLowerCase() === 'true'), z.boolean());

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3001),
  APP_ORIGIN: z.string().default('http://localhost:5173'),
  TRUST_PROXY: bool(false),
  COOKIE_SECURE: z.enum(['auto', 'true', 'false']).default('auto'),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(12),
  LOG_LEVEL: z.string().default('info'),
  DB_HOST: z.string().default('localhost'),
  DB_PORT: z.coerce.number().int().positive().default(3306),
  DB_NAME: z.string().min(1, 'DB_NAME fehlt'),
  DB_USER: z.string().min(1, 'DB_USER fehlt'),
  DB_PASSWORD: z.string().default(''),
  DB_TABLE_PREFIX: z.string().regex(/^[a-zA-Z0-9_]*$/).default(''),
  MASTER_KEY: z.string().min(1, 'MASTER_KEY fehlt (npm run genkey)'),
  MASTER_KEY_ID: z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/).default('k1'),
  MASTER_KEYS_PREVIOUS: z.string().default(''),
  PYTHON_BIN: z.string().default('python3'),
  EXCEL_TEMPLATE_PATH: z.string().default('./excel/templates/Arbeitszeitaufzeichnung_Vorlage.xlsx'),
});

export type AppConfig = z.infer<typeof schema> & { projectRoot: string; cookieSecure: boolean; templatePath: string };

let cached: AppConfig | null = null;

/** Liest die Konfiguration (einmalig, danach gecacht). Wirft mit verständlicher Meldung. */
export function getConfig(): AppConfig {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Konfigurationsfehler: ${msg}`);
  }
  const c = parsed.data;
  // Projektwurzel (enthält excel/): PROJECT_ROOT, sonst das Arbeitsverzeichnis bzw. dessen Elternordner (app/)
  const cwd = process.cwd();
  const projectRoot = resolve(
    process.env.PROJECT_ROOT || (!existsSync(resolve(cwd, 'excel')) && existsSync(resolve(cwd, '..', 'excel')) ? resolve(cwd, '..') : cwd),
  );
  cached = {
    ...c,
    projectRoot,
    cookieSecure: c.COOKIE_SECURE === 'auto' ? c.NODE_ENV === 'production' : c.COOKIE_SECURE === 'true',
    templatePath: resolve(projectRoot, c.EXCEL_TEMPLATE_PATH),
  };
  return cached;
}

/** Nur für Tests */
export function resetConfigCache(): void {
  cached = null;
}
