/** Laden der Konfiguration aus Infisical gegen einen lokalen Ersatzserver (ohne Datenbank). */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadInfisical } from '../src/server/infisical';

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void;
const json = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
};
const secret = (secretKey: string, secretValue: string, secretValueHidden = false) => ({ secretKey, secretValue, secretValueHidden });

let base = '';
let list: Handler;
let login: Handler;
let requests: Array<{ url: URL; auth?: string; body: string }> = [];
let logs: string[] = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const url = new URL(req.url!, base);
    requests.push({ url, auth: req.headers.authorization, body });
    (url.pathname === '/api/v1/auth/universal-auth/login' ? login : list)(req, res, body);
  });
});
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => {
  requests = [];
  logs = [];
  login = (_q, res) => json(res, 200, { accessToken: 'tok', expiresIn: 60, accessTokenMaxTTL: 60, tokenType: 'Bearer' });
  list = (_q, res) => json(res, 200, { secrets: [secret('MASTER_KEY', 'geheim-wert')] });
});

const env = (extra: Record<string, string> = {}): Record<string, string | undefined> => ({
  INFISICAL_DOMAIN: base,
  INFISICAL_UNIVERSAL_AUTH_CLIENT_ID: 'cid',
  INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET: 'csecret',
  INFISICAL_PROJECT_ID: 'proj',
  ...extra,
});
const load = (e: Record<string, string | undefined>) => loadInfisical(e, { attempts: 3, retryDelayMs: 1, timeoutMs: 2000, log: (m) => logs.push(m) });

describe('Infisical', () => {
  it('tut ohne Zugangsdaten nichts, auch bei leeren Variablen aus docker-compose', async () => {
    const e = { INFISICAL_PROJECT_ID: '', INFISICAL_ENVIRONMENT: 'prod', MASTER_KEY: 'bleibt' };
    expect(await load(e)).toEqual([]);
    expect(e.MASTER_KEY).toBe('bleibt');
    expect(requests).toHaveLength(0);
  });

  it('meldet unvollständige Einrichtung', async () => {
    await expect(load(env({ INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET: '' }))).rejects.toThrow('INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET');
  });

  it('meldet sich an, fragt den richtigen Pfad ab und überschreibt die Umgebung', async () => {
    list = (_q, res) => json(res, 200, { secrets: [secret('MASTER_KEY', 'geheim-wert'), secret('MASTER_KEY_ID', 'k2'), secret('MASTER_KEYS_PREVIOUS', '')] });
    const e = env({ MASTER_KEY_ID: 'k1', MASTER_KEYS_PREVIOUS: 'alt', INFISICAL_SECRET_PATH: '/temporion' });
    expect(await load(e)).toEqual(['MASTER_KEY', 'MASTER_KEY_ID', 'MASTER_KEYS_PREVIOUS']);
    expect(e).toMatchObject({ MASTER_KEY: 'geheim-wert', MASTER_KEY_ID: 'k2', MASTER_KEYS_PREVIOUS: '' });
    expect(JSON.parse(requests[0].body)).toEqual({ clientId: 'cid', clientSecret: 'csecret' });
    expect(requests[1].auth).toBe('Bearer tok');
    expect(requests[1].url.pathname).toBe('/api/v4/secrets');
    expect(Object.fromEntries(requests[1].url.searchParams)).toMatchObject({ projectId: 'proj', environment: 'prod', secretPath: '/temporion', includeImports: 'true' });
  });

  it('entfernt die Zugangsdaten aus der Umgebung und protokolliert keine Werte', async () => {
    const e = env();
    await load(e);
    expect(Object.keys(e).filter((k) => /CLIENT|PROJECT/.test(k))).toEqual([]);
    expect(logs.join()).toContain('MASTER_KEY');
    expect(logs.join()).not.toMatch(/geheim-wert|csecret|tok\b/);
    expect(await load(e)).toEqual([]); // zweiter Aufruf ist wirkungslos
  });

  it('übernimmt nur bekannte Variablen', async () => {
    list = (_q, res) => json(res, 200, { secrets: [secret('MASTER_KEY', 'x'), secret('NODE_OPTIONS', '--böse'), secret('PYTHON_BIN', '/tmp/x'), secret('FREMD', '1')] });
    const e = env();
    expect(await load(e)).toEqual(['MASTER_KEY']);
    expect(e.NODE_OPTIONS ?? e.PYTHON_BIN ?? e.FREMD).toBeUndefined();
  });

  it('Importe: späterer vor früherem, direkte Secrets vor Importen', async () => {
    list = (_q, res) => json(res, 200, {
      secrets: [secret('MASTER_KEY', 'direkt')],
      imports: [{ secrets: [secret('MASTER_KEY', 'i1'), secret('DB_USER', 'i1')] }, { secrets: [secret('DB_USER', 'i2')] }],
    });
    const e = env();
    await load(e);
    expect(e).toMatchObject({ MASTER_KEY: 'direkt', DB_USER: 'i2' });
  });

  it('wiederholt bei 5xx, aber nicht bei 401', async () => {
    let n = 0;
    login = (_q, res) => (++n < 3 ? json(res, 503, {}) : json(res, 200, { accessToken: 'tok' }));
    expect(await load(env())).toEqual(['MASTER_KEY']);
    expect(n).toBe(3);
    requests = [];
    login = (_q, res) => json(res, 401, { message: 'csecret falsch' });
    await expect(load(env())).rejects.toThrow(/Anmeldung bei Infisical: HTTP 401 \(Client-ID/);
    expect(requests).toHaveLength(1);
  });

  it('bricht ab bei verdeckten Werten, leerem Pfad, Weiterleitung und nicht erreichbarem Server', async () => {
    list = (_q, res) => json(res, 200, { secrets: [secret('MASTER_KEY', '<hidden>', true)] });
    await expect(load(env())).rejects.toThrow('darf den Wert von MASTER_KEY nicht lesen');
    list = (_q, res) => json(res, 200, { secrets: [] });
    await expect(load(env())).rejects.toThrow('keine von Temporion verwendete Variable');
    login = (_q, res) => { res.writeHead(307, { location: '/anderswo' }); res.end(); };
    await expect(load(env())).rejects.toThrow('nicht erreichbar');
    expect(requests.some((r) => r.url.pathname === '/anderswo')).toBe(false);
    await expect(load(env({ INFISICAL_DOMAIN: 'http://127.0.0.1:1' }))).rejects.toThrow('nicht erreichbar');
    await expect(load(env({ INFISICAL_DOMAIN: 'kaputt' }))).rejects.toThrow('INFISICAL_DOMAIN');
  });
});
