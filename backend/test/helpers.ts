/**
 * Test-Hilfen: App-Instanz, Agent mit Cookie-/CSRF-Handling, DB-Reset.
 * Der DB-Reset löscht AUSSCHLIESSLICH Tabellen mit Präfix "test_" (setup-env erzwingt DB_TABLE_PREFIX=test_).
 */
import request from 'supertest';
import type { Express } from 'express';
import type { DayInput, PublicUser } from '@azb/shared';
import { db } from '../src/db/knex';
import { runMigrations } from '../src/db/migrator';
import { initCrypto, resetCryptoState } from '../src/crypto/index';
import { resetRateLimits } from '../src/security/rateLimit';
import { createApp } from '../src/app';

export const ORIGIN = process.env.APP_ORIGIN ?? 'http://localhost:5173';
export const PASSWORD = 'Sicher!Passwort-2026';

const PREFIX = 'test_';

/** Droppt alle test_-Tabellen und migriert neu. */
export async function resetDatabase(): Promise<void> {
  if (process.env.DB_TABLE_PREFIX !== PREFIX) throw new Error('Tests nur mit DB_TABLE_PREFIX=test_ erlaubt');
  const [rows] = (await db.raw(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'test\\_%'",
  )) as [Array<{ name: string }>];
  const names = rows.map((r) => r.name).filter((n) => n.startsWith(PREFIX));
  if (names.length) {
    // Gleiche Verbindung für FOREIGN_KEY_CHECKS=0 und DROP
    await db.transaction(async (trx) => {
      await trx.raw('SET FOREIGN_KEY_CHECKS = 0');
      try {
        for (const n of names) await trx.raw('DROP TABLE IF EXISTS ??', [n]);
      } finally {
        await trx.raw('SET FOREIGN_KEY_CHECKS = 1');
      }
    });
  }
  resetCryptoState();
  initCrypto();
  await runMigrations();
  await resetRateLimits();
}

export function makeApp(): Express {
  initCrypto();
  return createApp();
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** Agent mit Session-Cookie und automatischem CSRF-Header. */
export class Client {
  readonly agent: ReturnType<typeof request.agent>;
  csrf: string | null = null;
  user: PublicUser | null = null;

  constructor(readonly app: Express) {
    this.agent = request.agent(app);
  }

  async ensureCsrf(): Promise<string> {
    if (!this.csrf) {
      const res = await this.agent.get('/api/auth/csrf').set('Origin', ORIGIN);
      this.csrf = res.body.csrfToken as string;
    }
    return this.csrf;
  }

  async req(method: Method, url: string, body?: unknown, opts: { csrf?: boolean } = {}) {
    const unsafe = method !== 'get';
    if (unsafe && opts.csrf !== false) await this.ensureCsrf();
    let r = this.agent[method](url).set('Origin', ORIGIN);
    if (unsafe && opts.csrf !== false && this.csrf) r = r.set('X-CSRF-Token', this.csrf);
    if (body !== undefined) r = r.send(body as object);
    return r;
  }

  get(url: string) { return this.req('get', url); }
  post(url: string, body?: unknown) { return this.req('post', url, body); }
  put(url: string, body?: unknown) { return this.req('put', url, body); }
  patch(url: string, body?: unknown) { return this.req('patch', url, body); }
  delete(url: string) { return this.req('delete', url); }

  async register(username: string, email = `${username}@example.test`, password = PASSWORD) {
    const res = await this.post('/api/auth/register', { username, email, password, passwordConfirm: password });
    if (res.status === 201) this.user = res.body.user;
    return res;
  }

  async login(username: string, password = PASSWORD, method?: string) {
    const res = await this.post('/api/auth/login', { username, password, ...(method ? { method } : {}) });
    if (res.status === 200) this.user = res.body.user;
    return res;
  }
}

/** Registriert den ersten Benutzer (Admin). */
export async function setupAdmin(app: Express, username = 'admin'): Promise<Client> {
  const c = new Client(app);
  const res = await c.register(username);
  if (res.status !== 201) throw new Error(`Admin-Registrierung fehlgeschlagen: ${res.status} ${JSON.stringify(res.body)}`);
  return c;
}

/** Legt (als Admin, mit kurzzeitig aktivierter Registrierung) einen normalen Benutzer an. */
export async function createUser(app: Express, admin: Client, username: string): Promise<Client> {
  await admin.put('/api/admin/system', { registrationEnabled: true });
  const c = new Client(app);
  const res = await c.register(username);
  await admin.put('/api/admin/system', { registrationEnabled: false });
  if (res.status !== 201) throw new Error(`Registrierung fehlgeschlagen: ${res.status} ${JSON.stringify(res.body)}`);
  return c;
}

export function day(partial: Partial<DayInput> = {}): DayInput {
  return { intervals: [], breakMode: 'none', breaks: [], breakMinutes: 0, note: '', absence: null, ...partial };
}
