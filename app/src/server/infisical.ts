/**
 * Optional: Konfiguration beim Start aus Infisical laden (Machine Identity mit Universal Auth).
 *
 * Läuft VOR allen Modulen, die config.ts lesen (siehe infisical-preload.ts, migrate-cli.ts, rotate-master-key.ts), und
 * importiert deshalb weder config noch logger. Werte aus Infisical haben Vorrang vor der Umgebung: docker-compose
 * setzt Standardwerte (z. B. MASTER_KEY_ID=k1), die sonst bei einer Rotation den Wert aus Infisical verdecken würden.
 * Schlägt das Laden fehl, startet die App nicht. Werte werden nie ausgegeben.
 */
type Env = Record<string, string | undefined>;

/** Nur diese Variablen werden übernommen – nie Prozesssteuerung wie NODE_OPTIONS, PYTHON_BIN oder PORT. */
export const INFISICAL_KEYS = [
  'APP_ORIGIN', 'TRUST_PROXY', 'COOKIE_SECURE', 'SESSION_TTL_HOURS', 'LOG_LEVEL',
  'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'DB_TABLE_PREFIX',
  'MASTER_KEY', 'MASTER_KEY_ID', 'MASTER_KEYS_PREVIOUS',
] as const;

const ID = 'INFISICAL_UNIVERSAL_AUTH_CLIENT_ID';
const SECRET = 'INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET';
const PROJECT = 'INFISICAL_PROJECT_ID';
const REQUIRED = [ID, SECRET, PROJECT];

interface RawSecret { secretKey: string; secretValue: string; secretValueHidden?: boolean }
interface SecretList { secrets: RawSecret[]; imports?: Array<{ secrets: RawSecret[] }> }

export interface InfisicalOptions { attempts?: number; retryDelayMs?: number; timeoutMs?: number; log?: (msg: string) => void }

class HttpError extends Error {
  constructor(readonly status: number, step: string) {
    super(`${step}: HTTP ${status}${HINTS[status] ? ` (${HINTS[status]})` : ''}`);
  }
}
const HINTS: Record<number, string> = {
  401: 'Client-ID oder Client-Secret ungültig bzw. abgelaufen',
  403: 'Machine Identity hat keinen Zugriff auf Projekt, Umgebung oder Pfad',
  404: 'Projekt, Umgebung oder Pfad nicht gefunden',
};

function baseUrl(env: Env): URL {
  const raw = env.INFISICAL_DOMAIN?.trim() || 'https://us.infisical.com';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('INFISICAL_DOMAIN ist keine gültige Adresse (z. B. https://eu.infisical.com).');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('INFISICAL_DOMAIN muss mit https:// beginnen.');
  return url;
}

/** Lädt die Werte nach `env`. Ohne INFISICAL_-Zugangsdaten passiert nichts. Liefert die Namen der übernommenen Variablen. */
export async function loadInfisical(env: Env = process.env, options: InfisicalOptions = {}): Promise<string[]> {
  const { attempts = 4, retryDelayMs = 1000, timeoutMs = 10_000, log = console.log } = options;
  const missing = REQUIRED.filter((k) => !env[k]?.trim());
  if (missing.length === REQUIRED.length) return [];
  if (missing.length) throw new Error(`Infisical ist unvollständig eingerichtet, es fehlt: ${missing.join(', ')}`);

  const base = baseUrl(env);
  if (base.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
    log('WARNUNG: Infisical wird unverschlüsselt über http abgefragt. Nur in einem vertrauenswürdigen internen Netz verwenden.');
  }

  /** JSON-Anfrage; Netzwerkfehler, 429 und 5xx werden wiederholt (z. B. Infisical startet gerade). */
  async function call<T>(step: string, path: string, init: RequestInit = {}): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      let error: Error;
      try {
        // Keine Weiterleitungen: Zugangsdaten gehen nur an die eingestellte Adresse
        const res = await fetch(new URL(path, base), { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
        if (res.ok) return (await res.json()) as T;
        await res.body?.cancel();
        error = new HttpError(res.status, step);
        if (res.status !== 429 && res.status < 500) throw error;
      } catch (err) {
        if (err instanceof HttpError && err.status !== 429 && err.status < 500) throw err;
        error = err instanceof HttpError ? err : new Error(`${step}: ${base.origin} ist nicht erreichbar oder antwortet ungültig`);
      }
      if (attempt >= attempts) throw error;
      await new Promise((r) => setTimeout(r, retryDelayMs * 2 ** (attempt - 1)));
    }
  }

  const { accessToken } = await call<{ accessToken?: string }>('Anmeldung bei Infisical', '/api/v1/auth/universal-auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientId: env[ID]!.trim(), clientSecret: env[SECRET]!.trim() }),
  });
  if (!accessToken) throw new Error('Anmeldung bei Infisical: Antwort ohne Zugriffstoken');

  const query = new URLSearchParams({
    projectId: env[PROJECT]!.trim(),
    environment: env.INFISICAL_ENVIRONMENT?.trim() || 'prod',
    secretPath: env.INFISICAL_SECRET_PATH?.trim() || '/',
    includeImports: 'true',
    expandSecretReferences: 'true',
  });
  const list = await call<SecretList>('Lesen der Secrets aus Infisical', `/api/v4/secrets?${query}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!Array.isArray(list.secrets)) throw new Error('Lesen der Secrets aus Infisical: unerwartete Antwort');

  // Importe zuerst (spätere überschreiben frühere), direkt im Pfad angelegte Secrets haben Vorrang
  const found = new Map<string, RawSecret>();
  for (const s of [...(list.imports ?? []).flatMap((i) => i.secrets), ...list.secrets]) found.set(s.secretKey, s);

  const applied: string[] = [];
  for (const key of INFISICAL_KEYS) {
    const s = found.get(key);
    if (!s) continue;
    if (s.secretValueHidden) throw new Error(`Infisical: Die Machine Identity darf den Wert von ${key} nicht lesen.`);
    env[key] = s.secretValue;
    applied.push(key);
  }
  if (!applied.length) throw new Error('Infisical: Im angegebenen Pfad liegt keine von Temporion verwendete Variable.');

  // Zugangsdaten nicht im Prozess behalten (Kindprozesse erben die Umgebung)
  for (const k of REQUIRED) delete env[k];
  log(`Konfiguration aus Infisical geladen: ${applied.join(', ')}`);
  return applied;
}

/** Für Startskripte: lädt oder beendet den Prozess mit verständlicher Meldung. */
export async function loadInfisicalOrExit(): Promise<void> {
  try {
    await loadInfisical();
  } catch (err) {
    console.error(`FEHLER: ${(err as Error).message}`);
    process.exit(1);
  }
}
