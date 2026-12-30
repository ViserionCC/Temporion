import type { RequestListener } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { resetConfigCache } from '../src/server/config';
import { errorHandler } from '../src/server/middleware/error';
import type { AppEnv } from '../src/server/http/ctx';
import {
  createApiLimiter,
  createLimiter,
  csrfProtection,
  hashPassword,
  issueCsrfToken,
  loginLimiter,
  needsRehash,
  redactPaths,
  resetRateLimits,
  sanitizeForLog,
  securityHeaderMap,
  validatePasswordPolicy,
  verifyPassword,
} from '../src/server/security/index';

/** Mini-Hono-App → Node-Listener (supertest), mit Client-IP-Kontext wie in der echten App. */
function listen(app: Hono<AppEnv>): RequestListener {
  app.onError(errorHandler);
  return getRequestListener((req, env) => app.fetch(req, { remoteIp: (env as { incoming: { socket: { remoteAddress?: string } } }).incoming.socket.remoteAddress }));
}
function newApp(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('ctx', { ip: c.env?.remoteIp ?? '127.0.0.1' });
    await next();
  });
  return app;
}

describe('Passwort-Hashing (Argon2id)', () => {
  it('erzeugt $argon2id$-Hashes mit OWASP-Parametern und verifiziert', async () => {
    const h = await hashPassword('Korrekt-Pferd-Batterie-42');
    expect(h.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(await verifyPassword(h, 'Korrekt-Pferd-Batterie-42')).toBe(true);
    expect(await verifyPassword(h, 'Korrekt-Pferd-Batterie-43')).toBe(false);
    expect(needsRehash(h)).toBe(false);
    expect(needsRehash('$argon2id$v=19$m=4096,t=1,p=1$abc$def')).toBe(true);
  });

  it('gleiche Passwörter ⇒ unterschiedliche Hashes (Salt)', async () => {
    expect(await hashPassword('Gleiches-Passwort-1')).not.toBe(await hashPassword('Gleiches-Passwort-1'));
  });

  it('verifyPassword fängt ungültige Hashes ab', async () => {
    expect(await verifyPassword('', 'x')).toBe(false);
    expect(await verifyPassword('kein-hash', 'x')).toBe(false);
    expect(await verifyPassword('$argon2id$kaputt', 'x')).toBe(false);
    expect(await verifyPassword(null as unknown as string, 'x')).toBe(false);
    const h = await hashPassword('Irgendwas-Langes-1');
    expect(await verifyPassword(h, '')).toBe(false);
    expect(await verifyPassword(h, 'a'.repeat(5000))).toBe(false);
  });
});

describe('Passwort-Richtlinie', () => {
  it('akzeptiert ein gutes Passwort', () => {
    expect(validatePasswordPolicy('Sonnenblume-Tisch-17', { username: 'max', email: 'max@example.at' })).toEqual([]);
  });

  it('Mindest- und Maximallänge', () => {
    expect(validatePasswordPolicy('kurz123')).toEqual(['Das Passwort muss mindestens 10 Zeichen lang sein.']);
    expect(validatePasswordPolicy('x1'.repeat(129))[0]).toMatch(/höchstens 256/);
    expect(validatePasswordPolicy('')).toEqual(['Bitte geben Sie ein Passwort ein.']);
  });

  it('nicht gleich Benutzername oder E-Mail', () => {
    expect(validatePasswordPolicy('Maximilian1', { username: 'maximilian1' })).toContain(
      'Das Passwort darf nicht dem Benutzernamen entsprechen.',
    );
    expect(validatePasswordPolicy('max.muster@example.at', { email: 'Max.Muster@example.at' })).toContain(
      'Das Passwort darf nicht der E-Mail-Adresse entsprechen.',
    );
  });

  it('triviale Passwörter werden abgelehnt', () => {
    for (const pw of ['1234567890', 'Passwort123', 'PASSWORD123', 'aaaaaaaaaaaa', 'Willkommen1']) {
      expect(validatePasswordPolicy(pw)).toContain('Das Passwort ist zu leicht zu erraten. Bitte wählen Sie ein anderes.');
    }
  });
});

function csrfApp(): RequestListener {
  const app = newApp();
  app.get('/api/auth/csrf', (c) => c.json({ csrfToken: issueCsrfToken(c) }));
  app.use('*', csrfProtection);
  app.get('/api/data', (c) => c.json({ ok: true }));
  app.post('/api/data', (c) => c.json({ ok: true }));
  app.delete('/api/data', (c) => c.body(null, 204));
  return listen(app);
}

async function getToken(app: RequestListener): Promise<{ token: string; cookie: string }> {
  const res = await request(app).get('/api/auth/csrf');
  const setCookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  const c = setCookie.find((s) => s.startsWith('azb_csrf='))!;
  return { token: res.body.csrfToken, cookie: c.split(';')[0]! };
}

describe('CSRF-Schutz', () => {
  const app = csrfApp();

  it('setzt Cookie azb_csrf (nicht HttpOnly, SameSite=Strict) und liefert Token', async () => {
    const res = await request(app).get('/api/auth/csrf');
    const c = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((s) => s.startsWith('azb_csrf='))!;
    expect(c).toMatch(/SameSite=Strict/i);
    expect(c).toMatch(/Path=\//);
    expect(c).not.toMatch(/HttpOnly/i);
    expect(res.body.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(c).toContain(res.body.csrfToken);
  });

  it('vorhandenes gültiges Token wird wiederverwendet', async () => {
    const { token, cookie } = await getToken(app);
    const res = await request(app).get('/api/auth/csrf').set('Cookie', cookie);
    expect(res.body.csrfToken).toBe(token);
  });

  it('GET ist ohne Token erlaubt', async () => {
    await request(app).get('/api/data').expect(200);
  });

  it('POST mit passendem Header+Cookie und erlaubter Origin ist erlaubt', async () => {
    const { token, cookie } = await getToken(app);
    await request(app)
      .post('/api/data')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', token)
      .set('Origin', 'http://localhost:5173')
      .send({})
      .expect(200);
    await request(app).delete('/api/data').set('Cookie', cookie).set('X-CSRF-Token', token).expect(204);
  });

  it('eigene Host-Origin ist erlaubt', async () => {
    const { token, cookie } = await getToken(app);
    const res = await request(app).post('/api/data').set('Cookie', cookie).set('X-CSRF-Token', token).set('Host', 'zeiten.example.at').set('Origin', 'http://zeiten.example.at');
    expect(res.status).toBe(200);
  });

  it('fehlender Header, fehlendes Cookie oder falsches Token ⇒ 403 CSRF_INVALID', async () => {
    const { token, cookie } = await getToken(app);
    const expected = { error: { code: 'CSRF_INVALID', message: 'Sicherheitstoken ungültig. Bitte Seite neu laden.' } };
    let res = await request(app).post('/api/data').set('Cookie', cookie).send({});
    expect(res.status).toBe(403);
    expect(res.body).toEqual(expected);
    res = await request(app).post('/api/data').set('X-CSRF-Token', token).send({});
    expect(res.status).toBe(403);
    const wrong = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    res = await request(app).put('/api/data').set('Cookie', cookie).set('X-CSRF-Token', wrong).send({});
    expect(res.status).toBe(403);
    res = await request(app).patch('/api/data').set('Cookie', cookie).set('X-CSRF-Token', 'kurz').send({});
    expect(res.status).toBe(403);
  });

  it('fremde Origin oder fremder Referer ⇒ 403 auch mit gültigem Token', async () => {
    const { token, cookie } = await getToken(app);
    const base = () => request(app).post('/api/data').set('Cookie', cookie).set('X-CSRF-Token', token);
    expect((await base().set('Origin', 'https://evil.example')).status).toBe(403);
    expect((await base().set('Origin', 'null')).status).toBe(403);
    expect((await base().set('Referer', 'https://evil.example/seite')).status).toBe(403);
    expect((await base().set('Referer', 'http://localhost:5173/tage')).status).toBe(200);
  });
});

describe('Rate Limiting', () => {
  it('liefert 429 im Vertragsformat', async () => {
    const hono = newApp();
    hono.use('*', createLimiter({ windowMs: 60_000, limit: 2, strict: true }));
    hono.get('/x', (c) => c.json({ ok: true }));
    const app = listen(hono);
    await request(app).get('/x').expect(200);
    await request(app).get('/x').expect(200);
    const res = await request(app).get('/x');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(typeof res.body.error.message).toBe('string');
    await resetRateLimits();
    await request(app).get('/x').expect(200);
  });

  it('Angemeldete zählen einzeln, auch wenn das Kontingent der gemeinsamen IP aufgebraucht ist', async () => {
    const hono = newApp();
    hono.use('*', async (c, next) => {
      const id = Number(c.req.header('x-test-user'));
      if (id) c.get('ctx').user = { id, username: `u${id}`, email: '', role: 'user', authSource: 'local', organizationId: null };
      await next();
    });
    hono.use('*', createApiLimiter({ limit: 2, strict: true }));
    hono.get('/x', (c) => c.json({ ok: true }));
    const app = listen(hono);
    const get = (user = 0) => request(app).get('/x').set('x-test-user', String(user));
    for (const status of [200, 200, 429]) await get().expect(status);
    for (const user of [1, 2]) for (const status of [200, 200, 429]) await get(user).expect(status);
    await resetRateLimits();
  });

  it('loginLimiter ist im Testmodus großzügig', async () => {
    const hono = newApp();
    hono.post('/login', loginLimiter, (c) => c.json({ error: { code: 'UNAUTHORIZED', message: 'x' } }, 401));
    const app = listen(hono);
    for (let i = 0; i < 15; i++) await request(app).post('/login').send({ username: 'max' }).expect(401);
    await resetRateLimits();
  });
});

describe('Security-Header', () => {
  it('setzt strikte CSP, Referrer-Policy und kein HSTS außerhalb production', () => {
    const h = securityHeaderMap({ production: false });
    const csp = h['Content-Security-Policy']!;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("img-src 'self' data:");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(h['Referrer-Policy']).toBe('no-referrer');
    expect(h['Strict-Transport-Security']).toBeUndefined();
    expect(h['X-Content-Type-Options']).toBe('nosniff');
  });

  it('erlaubt Inline-Skripte nur mit Nonce und erzwingt in production über https HSTS', () => {
    const h = securityHeaderMap({ production: true, https: true, nonce: 'abc123' });
    expect(h['Content-Security-Policy']).toContain('upgrade-insecure-requests');
    expect(h['Content-Security-Policy']).toContain("script-src 'self' 'nonce-abc123'");
    expect(h['Content-Security-Policy']).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(h['Strict-Transport-Security']).toContain('max-age=31536000');
  });
});

describe('Security-Header über http', () => {
  it('sendet in production ohne https weder HSTS noch upgrade-insecure-requests (sonst bleibt die Seite im LAN leer)', () => {
    const h = securityHeaderMap({ production: true, https: false, nonce: 'n' });
    expect(h['Strict-Transport-Security']).toBeUndefined();
    expect(h['Content-Security-Policy']).not.toContain('upgrade-insecure-requests');
    expect(h['Content-Security-Policy']).toContain("script-src 'self' 'nonce-n'");
  });

  it('leitet https aus APP_ORIGIN ab', () => {
    const original = process.env.APP_ORIGIN;
    try {
      process.env.APP_ORIGIN = 'https://zeit.example.org';
      resetConfigCache();
      expect(securityHeaderMap({ production: true })['Strict-Transport-Security']).toBeDefined();
      process.env.APP_ORIGIN = 'http://192.168.1.20:3001';
      resetConfigCache();
      expect(securityHeaderMap({ production: true })['Strict-Transport-Security']).toBeUndefined();
    } finally {
      if (original === undefined) delete process.env.APP_ORIGIN;
      else process.env.APP_ORIGIN = original;
      resetConfigCache();
    }
  });
});

describe('Log-Redaction', () => {
  it('enthält alle sensiblen Pfade', () => {
    for (const p of ['password', 'passwordConfirm', 'currentPassword', 'newPassword', 'bindPassword', 'req.headers.cookie', 'req.headers.authorization', 'req.headers["x-csrf-token"]', 'res.headers["set-cookie"]']) {
      expect(redactPaths).toContain(p);
    }
  });

  it('sanitizeForLog entfernt sensible Schlüssel rekursiv', () => {
    expect(sanitizeForLog({ user: 'max', password: 'x', nested: { bindPassword: 'y', ok: 1 } })).toEqual({
      user: 'max',
      password: '[REDACTED]',
      nested: { bindPassword: '[REDACTED]', ok: 1 },
    });
  });
});
