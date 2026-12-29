/**
 * API-Client: fetch-Wrapper mit CSRF-Double-Submit-Token, einheitlichen Fehlern (ApiError)
 * und 401-Behandlung. Es werden keine Passwörter/Schlüssel im Browser gespeichert –
 * das CSRF-Token liegt nur im Speicher (und als Cookie, vom Server gesetzt).
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  /** Detailmeldungen (z. B. Validierungsfehler) als Textliste */
  get detailMessages(): string[] {
    return extractDetailMessages(this.details);
  }
}

export function extractDetailMessages(details: unknown): string[] {
  if (!details) return [];
  if (typeof details === 'string') return [details];
  if (Array.isArray(details)) {
    return details.flatMap((d) => {
      if (typeof d === 'string') return [d];
      if (d && typeof d === 'object' && 'message' in d && typeof (d as { message: unknown }).message === 'string') {
        const path = (d as { path?: unknown }).path;
        const msg = (d as { message: string }).message;
        const p = Array.isArray(path) ? path.join('.') : typeof path === 'string' ? path : '';
        return [p ? `${p}: ${msg}` : msg];
      }
      return [];
    });
  }
  if (typeof details === 'object') {
    const obj = details as Record<string, unknown>;
    if (Array.isArray(obj.errors)) return extractDetailMessages(obj.errors);
    if (Array.isArray(obj.issues)) return extractDetailMessages(obj.issues);
  }
  return [];
}

/** Liefert eine gut lesbare Fehlermeldung für beliebige Fehler. */
export function errorMessage(err: unknown, fallback = 'Es ist ein Fehler aufgetreten.'): string {
  if (err instanceof ApiError) return err.message || fallback;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const BASE = '/api';

let csrfToken: string | null = null;
let csrfPromise: Promise<string> | null = null;
let unauthorizedHandler: (() => void) | null = null;

/** Wird vom Auth-Provider gesetzt: reagiert auf 401 (Sitzung abgelaufen). */
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

/** Nur für Tests: internen Zustand zurücksetzen. */
export function __resetApiState(): void {
  csrfToken = null;
  csrfPromise = null;
  unauthorizedHandler = null;
}

async function fetchCsrfToken(): Promise<string> {
  if (!csrfPromise) {
    csrfPromise = (async () => {
      const res = await safeFetch(`${BASE}/auth/csrf`, { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (!res.ok) throw await toApiError(res);
      const data = (await res.json()) as { csrfToken?: string };
      if (!data.csrfToken) throw new ApiError(500, 'CSRF_MISSING', 'Sicherheitstoken konnte nicht geladen werden.');
      csrfToken = data.csrfToken;
      return data.csrfToken;
    })().finally(() => {
      csrfPromise = null;
    });
  }
  return csrfPromise;
}

async function safeFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK_ERROR', 'Der Server ist nicht erreichbar. Bitte Verbindung prüfen.');
  }
}

async function toApiError(res: Response): Promise<ApiError> {
  let code = 'HTTP_' + res.status;
  let message = defaultMessage(res.status);
  let details: unknown;
  try {
    const ct = res.headers.get('content-type') ?? '';
    if (ct.includes('application/json')) {
      const body = (await res.json()) as { error?: { code?: string; message?: string; details?: unknown } };
      if (body?.error) {
        code = body.error.code ?? code;
        message = body.error.message ?? message;
        details = body.error.details;
      }
    }
  } catch {
    /* Body nicht lesbar – Standardmeldung verwenden */
  }
  return new ApiError(res.status, code, message, details);
}

function defaultMessage(status: number): string {
  switch (status) {
    case 400: return 'Die Eingaben sind ungültig.';
    case 401: return 'Bitte melden Sie sich an.';
    case 403: return 'Keine Berechtigung für diese Aktion.';
    case 404: return 'Nicht gefunden.';
    case 409: return 'Konflikt mit vorhandenen Daten.';
    case 413: return 'Die Datei ist zu groß.';
    case 429: return 'Zu viele Anfragen. Bitte kurz warten und erneut versuchen.';
    default: return status >= 500 ? 'Interner Serverfehler. Bitte später erneut versuchen.' : `Anfrage fehlgeschlagen (Status ${status}).`;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  signal?: AbortSignal;
  /** 401 nicht global behandeln (z. B. /auth/me, Login) */
  skipAuthRedirect?: boolean;
}

export function buildUrl(path: string, query?: RequestOptions['query']): string {
  const url = `${BASE}${path.startsWith('/') ? path : `/${path}`}`;
  if (!query) return url;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `${url}?${s}` : url;
}

async function rawRequest(path: string, opts: RequestOptions = {}): Promise<Response> {
  const method = opts.method ?? 'GET';
  const unsafe = UNSAFE.has(method);
  const url = buildUrl(path, opts.query);

  const send = async (): Promise<Response> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    let body: BodyInit | undefined;
    if (opts.body instanceof FormData) {
      body = opts.body; // Content-Type (multipart boundary) setzt der Browser
    } else if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    if (unsafe) headers['X-CSRF-Token'] = csrfToken ?? (await fetchCsrfToken());
    return safeFetch(url, { method, headers, body, credentials: 'same-origin', signal: opts.signal });
  };

  let res = await send();
  if (unsafe && res.status === 403) {
    // Bei ungültigem CSRF-Token einmal neu holen und wiederholen
    const err = await toApiError(res.clone());
    if (err.code === 'CSRF_INVALID') {
      csrfToken = null;
      await fetchCsrfToken();
      res = await send();
    }
  }
  if (!res.ok) {
    const err = await toApiError(res);
    if (res.status === 401 && !opts.skipAuthRedirect) unauthorizedHandler?.();
    throw err;
  }
  return res;
}

/** JSON-Request. 204 → undefined. */
export async function api<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await rawRequest(path, opts);
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  if (!ct.includes('application/json')) return undefined as T;
  return (await res.json()) as T;
}

/** Dateiname aus Content-Disposition (RFC 6266 / 5987) */
export function filenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (star) {
    try {
      return sanitizeFilename(decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')), fallback);
    } catch {
      /* ignorieren */
    }
  }
  const plain = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;]+)/.exec(header);
  const name = plain?.[1] ?? plain?.[2]?.trim();
  return name ? sanitizeFilename(name, fallback) : fallback;
}

function sanitizeFilename(name: string, fallback: string): string {
  const cleaned = name.replace(/[/\\?%*:|"<>\u0000-\u001f]/g, '_').trim();
  return cleaned || fallback;
}

/** Datei-Download (GET) als Blob inkl. Dateiname aus Content-Disposition */
export async function apiDownload(
  path: string,
  query?: RequestOptions['query'],
  fallbackName = 'Arbeitszeitaufzeichnung.xlsx',
): Promise<{ blob: Blob; filename: string }> {
  const res = await rawRequest(path, { method: 'GET', query });
  const blob = await res.blob();
  return { blob, filename: filenameFromDisposition(res.headers.get('content-disposition'), fallbackName) };
}

/** Löst den Browser-Download eines Blobs aus. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
