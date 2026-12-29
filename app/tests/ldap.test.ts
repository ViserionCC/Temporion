/**
 * Tests für das LDAP/AD-Modul gegen einen In-Process-LDAP-Server (ldapjs).
 *
 * - LDAPS-Server mit zur Laufzeit erzeugtem, selbstsigniertem Zertifikat (openssl). Ist kein
 *   openssl verfügbar, werden die LDAPS-Tests übersprungen (siehe docs/LDAP.md).
 * - Ein Klartext-LDAP-Server ohne StartTLS-Unterstützung prüft, dass NIE unverschlüsselt
 *   gebunden wird.
 * - DB-Tests verwenden ausschließlich Tabellen mit Präfix `test_` (setup-env.ts erzwingt das).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net, { type AddressInfo } from 'node:net';
import tls from 'node:tls';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import request from 'supertest';
import ldap from 'ldapjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LdapConfig, LdapKind } from '@azb/shared';
import { AppError } from '../src/server/errors';
import { authenticateWithConfig, escapeFilterValue, normalizeLoginName } from '../src/server/ldap/auth';
import { defaultLdapConfig, ldapConfigInputSchema, type LdapRuntimeConfig } from '../src/server/ldap/config';
import { SecureLdapConnection } from '../src/server/ldap/client';
import { testLdapConnection } from '../src/server/ldap/test';

// ---------------------------------------------------------------------------
// Zertifikat
// ---------------------------------------------------------------------------

function findOpenssl(): string | null {
  const candidates = [
    process.env.OPENSSL_BIN,
    'openssl',
  ].filter((c): c is string => !!c);
  for (const c of candidates) {
    try {
      execFileSync(c, ['version'], { stdio: 'pipe' });
      return c;
    } catch {
      /* nächster Kandidat */
    }
  }
  return null;
}

interface Cert {
  cert: string;
  key: string;
}

function makeSelfSigned(openssl: string, cn: string): Cert {
  const dir = mkdtempSync(join(tmpdir(), 'azb-ldap-'));
  try {
    const keyFile = join(dir, 'key.pem');
    const certFile = join(dir, 'cert.pem');
    execFileSync(
      openssl,
      [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1',
        '-keyout', keyFile, '-out', certFile,
        '-subj', `/CN=${cn}`,
        '-addext', `subjectAltName=DNS:${cn}`,
      ],
      { stdio: 'pipe' },
    );
    return { cert: readFileSync(certFile, 'utf8'), key: readFileSync(keyFile, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const OPENSSL = findOpenssl();
const CERT = OPENSSL ? makeSelfSigned(OPENSSL, 'localhost') : null;
const OTHER_CERT = OPENSSL ? makeSelfSigned(OPENSSL, 'localhost') : null; // fremde CA

// ---------------------------------------------------------------------------
// Test-Verzeichnis
// ---------------------------------------------------------------------------

const BASE = 'dc=example,dc=com';
const SERVICE_DN = 'cn=reader,dc=example,dc=com';
const SERVICE_PW = 'reader-secret';

interface DirEntry {
  dn: string;
  attributes: Record<string, string | string[]>;
  password?: string;
}

const GROUP_DN = 'cn=zeiterfassung,ou=groups,dc=example,dc=com';
const ENTRIES: DirEntry[] = [
  { dn: BASE, attributes: { objectClass: ['top', 'domain'], dc: 'example' } },
  { dn: 'ou=people,dc=example,dc=com', attributes: { objectClass: ['organizationalUnit'], ou: 'people' } },
  { dn: 'ou=groups,dc=example,dc=com', attributes: { objectClass: ['organizationalUnit'], ou: 'groups' } },
  { dn: SERVICE_DN, attributes: { objectClass: ['person'], cn: 'reader' }, password: SERVICE_PW },
  {
    dn: 'uid=alice,ou=people,dc=example,dc=com',
    attributes: {
      objectClass: ['inetOrgPerson', 'user'],
      uid: 'alice',
      sAMAccountName: 'alice',
      cn: 'Alice Muster',
      mail: 'alice@example.com',
      entryUUID: '5D2C7E0A-1111-4222-8333-444455556666',
      memberOf: GROUP_DN,
    },
    password: 'alice-pw',
  },
  {
    dn: 'uid=bob,ou=people,dc=example,dc=com',
    attributes: { objectClass: ['inetOrgPerson', 'user'], uid: 'bob', sAMAccountName: 'bob', cn: 'Bob', mail: 'bob@example.com' },
    password: 'bob-pw',
  },
  {
    // Benutzer mit Sonderzeichen im Namen (Escaping von Klammern/Stern)
    dn: 'uid=a(b)c*,ou=people,dc=example,dc=com',
    attributes: { objectClass: ['inetOrgPerson'], uid: 'a(b)c*', cn: 'Sonder' },
    password: 'sonder-pw',
  },
  {
    dn: GROUP_DN,
    attributes: { objectClass: ['groupOfNames'], cn: 'zeiterfassung', member: ['uid=alice,ou=people,dc=example,dc=com'] },
  },
];

interface ServerHandle {
  port: number;
  binds: { dn: string; emptyPassword: boolean }[];
  filters: string[];
  close: () => Promise<void>;
}

const norm = (dn: string) => dn.replace(/\s+/g, '').toLowerCase();

function lcAttrs(attrs: Record<string, string | string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(attrs)) out[k.toLowerCase()] = Array.isArray(v) ? v : [v];
  return out;
}

/** `\XX`-Sequenzen dekodieren (ldapjs liefert Filterwerte maskiert). */
function unescapeValue(v: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '\\' && /^[0-9a-fA-F]{2}$/.test(v.slice(i + 1, i + 3))) {
      bytes.push(parseInt(v.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(...Buffer.from(v[i], 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Eigener, minimaler Filter-Matcher für den Testserver (and/or/not/equality/presence). */
function matchFilter(f: any, attrs: Record<string, string[]>): boolean {
  switch (f.constructor.name) {
    case 'AndFilter':
      return f.clauses.every((c: any) => matchFilter(c, attrs));
    case 'OrFilter':
      return f.clauses.some((c: any) => matchFilter(c, attrs));
    case 'NotFilter':
      return !matchFilter(f.filter, attrs);
    case 'PresenceFilter':
      return (attrs[String(f.attribute).toLowerCase()] ?? []).length > 0;
    case 'EqualityFilter': {
      const attr = String(f.attribute).toLowerCase();
      const want = unescapeValue(String(f.value));
      const ci = attr === 'objectclass' || attr === 'member' || attr === 'memberof';
      return (attrs[attr] ?? []).some((v) => (ci ? v.toLowerCase() === want.toLowerCase() : v === want));
    }
    default:
      return false;
  }
}

async function startServer(opts: { tls?: Cert; allowAnonymous?: boolean } = {}): Promise<ServerHandle> {
  const server = opts.tls ? ldap.createServer({ certificate: opts.tls.cert, key: opts.tls.key }) : ldap.createServer();
  const binds: ServerHandle['binds'] = [];
  const filters: string[] = [];
  server.on('error', () => {
    /* Parserfehler (z. B. TLS-ClientHello auf Klartext-Port) sind in Tests erwartet */
  });

  server.bind(BASE, (req: any, res: any, next: any) => {
    const dn = norm(req.dn.toString());
    const pw = String(req.credentials ?? '');
    binds.push({ dn, emptyPassword: pw === '' });
    const entry = ENTRIES.find((e) => norm(e.dn) === dn);
    if (!entry?.password || entry.password !== pw) return next(new ldap.InvalidCredentialsError());
    res.end();
    return next();
  });

  server.search(BASE, (req: any, res: any, next: any) => {
    const bound = norm(String(req.connection?.ldap?.bindDN ?? ''));
    const anonymous = !bound || bound === 'cn=anonymous';
    if (anonymous && !opts.allowAnonymous) return next(new ldap.InsufficientAccessRightsError());
    filters.push(req.filter.toString());
    const base = norm(req.dn.toString());
    if (!ENTRIES.some((e) => norm(e.dn) === base)) return next(new ldap.NoSuchObjectError());
    // ldapjs vergleicht angeforderte Attribute case-sensitiv → alle Attribute senden,
    // die Auswahl übernimmt der Client (ldapts).
    res.attributes = [];
    for (const e of ENTRIES) {
      const dn = norm(e.dn);
      const inScope =
        req.scope === 'base' ? dn === base : req.scope === 'one' ? dn.endsWith(`,${base}`) && dn.split(',').length === base.split(',').length + 1 : dn === base || dn.endsWith(`,${base}`);
      if (!inScope) continue;
      if (matchFilter(req.filter, lcAttrs(e.attributes))) res.send({ dn: e.dn, attributes: { ...e.attributes } });
    }
    res.end();
    return next();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = ((server as any).server.address() as AddressInfo).port;
  return {
    port,
    binds,
    filters,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function cfgFor(kind: LdapKind, port: number, extra: Partial<LdapRuntimeConfig> = {}): LdapRuntimeConfig {
  return {
    ...defaultLdapConfig(kind),
    enabled: true,
    host: 'localhost',
    port,
    security: 'ldaps',
    rejectUnauthorized: true,
    caCert: CERT?.cert ?? '',
    baseDn: BASE,
    bindDn: SERVICE_DN,
    bindPassword: SERVICE_PW,
    timeoutMs: 3000,
    ...(kind === 'ad' ? { userFilter: '(&(objectClass=user)(sAMAccountName={{username}}))' } : {}),
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Reine Funktionen
// ---------------------------------------------------------------------------

describe('LDAP-Hilfsfunktionen', () => {
  it('maskiert Filterwerte nach RFC 4515', () => {
    expect(escapeFilterValue('*)(uid=*')).toBe('\\2a\\29\\28uid=\\2a');
    expect(escapeFilterValue('a\\b')).toBe('a\\5cb');
    expect(escapeFilterValue('x\u0000y')).toBe('x\\00y');
    expect(escapeFilterValue('müller.max')).toBe('müller.max');
  });

  it('normalisiert AD-Anmeldenamen (DOMAIN\\user, UPN)', () => {
    expect(normalizeLoginName('ad', 'FIRMA\\max')).toBe('max');
    expect(normalizeLoginName('ad', 'max@firma.local')).toBe('max');
    expect(normalizeLoginName('ad', '  max ')).toBe('max');
    expect(normalizeLoginName('ad', 'FIRMA\\')).toBeNull();
    expect(normalizeLoginName('ldap', 'max@firma.local')).toBe('max@firma.local');
    expect(normalizeLoginName('ldap', '')).toBeNull();
    expect(normalizeLoginName('ldap', 'a\nb')).toBeNull();
    expect(normalizeLoginName('ldap', 'x'.repeat(300))).toBeNull();
  });

  it('validiert die Konfiguration (zod)', () => {
    const valid = { ...defaultLdapConfig('ldap'), enabled: true, host: 'ldap.firma.local', baseDn: 'dc=firma,dc=local' };
    expect(ldapConfigInputSchema('ldap').safeParse(valid).success).toBe(true);
    const bad = (patch: Record<string, unknown>, kind: LdapKind = 'ldap') =>
      ldapConfigInputSchema(kind).safeParse({ ...valid, ...patch }).success;
    expect(bad({ host: 'ldap://ldap.firma.local' })).toBe(false);
    expect(bad({ host: 'ldap.firma.local/x' })).toBe(false);
    expect(bad({ host: 'ldap.firma.local:389' })).toBe(false);
    expect(bad({ port: 0 })).toBe(false);
    expect(bad({ port: 70000 })).toBe(false);
    expect(bad({ security: 'none' })).toBe(false);
    expect(bad({ security: 'plain' })).toBe(false);
    expect(bad({ baseDn: 'firma.local' })).toBe(false);
    expect(bad({ userFilter: '(uid=admin)' })).toBe(false);
    expect(bad({ userFilter: '(&(uid={{username}})' })).toBe(false);
    expect(bad({ groupFilter: '(memberOf=cn=x,dc=y' })).toBe(false);
    expect(bad({ timeoutMs: 500 })).toBe(false);
    expect(bad({ timeoutMs: 60000 })).toBe(false);
    expect(bad({ caCert: 'kein pem' })).toBe(false);
    expect(bad({ bindDn: 'svc@firma.local' })).toBe(false);
    expect(bad({ bindDn: 'svc@firma.local', userFilter: defaultLdapConfig('ad').userFilter }, 'ad')).toBe(true);
    expect(bad({ bindDn: 'FIRMA\\svc' }, 'ad')).toBe(true);
    expect(bad({ host: '10.0.0.5', bindDn: 'cn=Doe\\, John,ou=people,dc=firma,dc=local' })).toBe(true);
    // Deaktiviert darf unvollständig gespeichert werden
    expect(ldapConfigInputSchema('ad').safeParse({ ...defaultLdapConfig('ad') }).success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Unverschlüsselte Verbindungen
// ---------------------------------------------------------------------------

describe('Verbindungssicherheit (ohne TLS-Server)', () => {
  let plain: ServerHandle;
  beforeAll(async () => {
    plain = await startServer();
  });
  afterAll(async () => {
    await plain.close();
  });

  it('StartTLS gegen Server ohne TLS: Abbruch, es wird nie gebunden', async () => {
    const cfg = cfgFor('ldap', plain.port, { security: 'starttls' });
    await expect(authenticateWithConfig('ldap', cfg, 'alice', 'alice-pw')).rejects.toThrow();
    expect(plain.binds).toHaveLength(0);
    const result = await testLdapConnection('ldap', cfg, { username: 'alice', password: 'alice-pw' });
    expect(result.ok).toBe(false);
    const tlsStep = result.steps.find((s) => s.name === 'TLS / Zertifikat');
    expect(tlsStep?.ok).toBe(false);
    expect(result.steps.some((s) => s.name === 'Service-Bind')).toBe(false);
    expect(plain.binds).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain(SERVICE_PW);
  });

  it('LDAPS gegen Klartext-Port schlägt fehl, ohne Credentials zu senden', async () => {
    const cfg = cfgFor('ldap', plain.port, { security: 'ldaps', timeoutMs: 2000 });
    await expect(authenticateWithConfig('ldap', cfg, 'alice', 'alice-pw')).rejects.toThrow();
    expect(plain.binds).toHaveLength(0);
  });

  it('unbekannte Sicherheitsstufe wird im Verbindungstest abgelehnt', async () => {
    const cfg = cfgFor('ldap', plain.port, { security: 'none' as never });
    const result = await testLdapConnection('ldap', cfg);
    expect(result.ok).toBe(false);
    expect(result.steps[0].name).toBe('Konfiguration');
    expect(result.steps[0].message).toMatch(/unverschlüsselt/);
    expect(plain.binds).toHaveLength(0);
  });

  it('Verbindungsfehler im Test: verständliche Meldung', async () => {
    const result = await testLdapConnection('ldap', cfgFor('ldap', 1, { timeoutMs: 1000 }));
    expect(result.ok).toBe(false);
    expect(result.steps.at(-1)?.name).toBe('Verbindung (TCP)');
  });
});

// ---------------------------------------------------------------------------
// StartTLS
// ---------------------------------------------------------------------------

/**
 * Server mit echtem StartTLS-Ablauf (RFC 4511, 4.14): wartet unverschlüsselt auf die StartTLS-Anfrage, bestätigt sie,
 * wechselt auf TLS und reicht den entschlüsselten Verkehr an den Klartext-Testserver weiter.
 */
async function startStartTlsServer(cert: Cert, backendPort: number) {
  const beforeTls: Buffer[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((raw) => {
    sockets.add(raw);
    raw.on('error', () => {});
    raw.once('data', (first: Buffer) => {
      beforeTls.push(first);
      if (!first.includes('1.3.6.1.4.1.1466.20037')) return void raw.destroy();
      const id = first[4]!; // LDAPMessage: 30 len 02 01 <id>
      raw.write(Buffer.from([0x30, 0x0c, 0x02, 0x01, id, 0x78, 0x07, 0x0a, 0x01, 0x00, 0x04, 0x00, 0x04, 0x00]));
      const secure = new tls.TLSSocket(raw, { isServer: true, cert: cert.cert, key: cert.key });
      const backend = net.connect(backendPort, '127.0.0.1');
      sockets.add(backend);
      secure.on('close', () => backend.destroy());
      secure.on('error', () => backend.destroy());
      backend.on('error', () => secure.destroy());
      secure.pipe(backend).pipe(secure);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return {
    port: (server.address() as AddressInfo).port,
    beforeTls,
    sockets,
    close: () => new Promise<void>((resolve) => { for (const x of sockets) x.destroy(); server.close(() => resolve()); }),
  };
}

describe.skipIf(!CERT)('Anmeldung über StartTLS', () => {
  let backend: ServerHandle;
  let srv: Awaited<ReturnType<typeof startStartTlsServer>>;
  beforeAll(async () => {
    backend = await startServer();
    srv = await startStartTlsServer(CERT!, backend.port);
  });
  afterAll(async () => {
    await srv.close();
    await backend.close();
  });

  it('meldet an, vor dem TLS-Wechsel geht nur die StartTLS-Anfrage hinaus', async () => {
    const cfg = cfgFor('ldap', srv.port, { security: 'starttls' });
    const res = await authenticateWithConfig('ldap', cfg, 'alice', 'alice-pw');
    expect(JSON.stringify(res)).toContain('alice@example.com');
    const test = await testLdapConnection('ldap', cfg, { username: 'alice', password: 'alice-pw' });
    expect(test.steps.filter((s) => !s.ok)).toEqual([]);
    expect(test.ok).toBe(true);
    const clear = Buffer.concat(srv.beforeTls).toString('latin1');
    expect(clear).not.toContain(SERVICE_PW);
    expect(clear).not.toContain('alice');
  });

  it('lehnt ein fremdes Zertifikat ab, ohne zu binden', async () => {
    const before = backend.binds.length;
    const cfg = cfgFor('ldap', srv.port, { security: 'starttls', caCert: OTHER_CERT!.cert });
    await expect(authenticateWithConfig('ldap', cfg, 'alice', 'alice-pw')).rejects.toThrow();
    expect(backend.binds).toHaveLength(before);
  });

  it('baut nach einem Abbruch keine neue, unverschlüsselte Verbindung auf', async () => {
    const conn = await SecureLdapConnection.open(cfgFor('ldap', srv.port, { security: 'starttls' }));
    const connections = srv.beforeTls.length;
    for (const x of srv.sockets) x.destroy();
    await new Promise((r) => setTimeout(r, 100));
    await expect(conn.bind(SERVICE_DN, SERVICE_PW)).rejects.toThrow();
    // auch die Bibliothek selbst darf nicht neu verbinden
    await expect((conn as unknown as { client: { bind: (d: string, p: string) => Promise<void> } }).client.bind(SERVICE_DN, SERVICE_PW)).rejects.toThrow();
    await conn.close();
    expect(srv.beforeTls).toHaveLength(connections);
  });
});

// ---------------------------------------------------------------------------
// LDAPS
// ---------------------------------------------------------------------------

describe.skipIf(!CERT)('Anmeldung über LDAPS (In-Process-Server)', () => {
  let srv: ServerHandle;
  beforeAll(async () => {
    srv = await startServer({ tls: CERT! });
  });
  afterAll(async () => {
    await srv?.close();
  });
  beforeEach(() => {
    srv.binds.length = 0;
    srv.filters.length = 0;
  });

  it('erfolgreiche Anmeldung liefert Benutzername, E-Mail und externe ID', async () => {
    const r = await authenticateWithConfig('ldap', cfgFor('ldap', srv.port), 'alice', 'alice-pw');
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.user).toEqual({
      username: 'alice',
      email: 'alice@example.com',
      externalId: 'uuid:5d2c7e0a-1111-4222-8333-444455556666',
    });
    expect(srv.binds.map((b) => b.dn)).toEqual([SERVICE_DN, 'uid=alice,ou=people,dc=example,dc=com']);
  });

  it('falsches Passwort → invalid_password', async () => {
    const r = await authenticateWithConfig('ldap', cfgFor('ldap', srv.port), 'alice', 'falsch');
    expect(r.status).toBe('invalid_password');
  });

  it('leeres Passwort wird abgelehnt, ohne den Server zu kontaktieren', async () => {
    const r = await authenticateWithConfig('ldap', cfgFor('ldap', srv.port), 'alice', '');
    expect(r.status).toBe('invalid_input');
    expect(srv.binds).toHaveLength(0);
  });

  it('unbekannter Benutzer → not_found', async () => {
    const r = await authenticateWithConfig('ldap', cfgFor('ldap', srv.port), 'mallory', 'x');
    expect(r.status).toBe('not_found');
  });

  it.each(['*', '*)(uid=*', 'alice)(|(uid=*', '*)(objectClass=*', 'ali*', '\\2a'])(
    'Filter-Injection %s wird maskiert',
    async (evil) => {
      const r = await authenticateWithConfig('ldap', cfgFor('ldap', srv.port), evil, 'alice-pw');
      expect(r.status).toBe('not_found');
      // Kein Bind als Benutzer erfolgt (nur Service-Bind)
      expect(srv.binds.map((b) => b.dn)).toEqual([SERVICE_DN]);
      expect(srv.filters[0]).not.toMatch(/uid=\*/);
    },
  );

  it('Benutzername mit Sonderzeichen wird korrekt (maskiert) gefunden', async () => {
    const r = await authenticateWithConfig('ldap', cfgFor('ldap', srv.port), 'a(b)c*', 'sonder-pw');
    expect(r.status).toBe('ok');
  });

  it('mehrdeutiger Filter → ambiguous', async () => {
    const cfg = cfgFor('ldap', srv.port, { userFilter: '(|(objectClass=inetOrgPerson)(uid={{username}}))' });
    const r = await authenticateWithConfig('ldap', cfg, 'alice', 'alice-pw');
    expect(r.status).toBe('ambiguous');
  });

  it('Gruppenfilter (memberOf) – Mitglied ja, Nicht-Mitglied nein', async () => {
    const cfg = cfgFor('ldap', srv.port, { groupFilter: `(memberOf=${GROUP_DN})` });
    expect((await authenticateWithConfig('ldap', cfg, 'alice', 'alice-pw')).status).toBe('ok');
    srv.binds.length = 0;
    expect((await authenticateWithConfig('ldap', cfg, 'bob', 'bob-pw')).status).toBe('not_in_group');
    // Bob wurde nicht gebunden (Gruppenprüfung vor Passwortprüfung)
    expect(srv.binds.map((b) => b.dn)).toEqual([SERVICE_DN]);
  });

  it('Gruppenfilter mit {{dn}} (groupOfNames/member)', async () => {
    const cfg = cfgFor('ldap', srv.port, { groupFilter: '(&(objectClass=groupOfNames)(cn=zeiterfassung)(member={{dn}}))' });
    expect((await authenticateWithConfig('ldap', cfg, 'alice', 'alice-pw')).status).toBe('ok');
    expect((await authenticateWithConfig('ldap', cfg, 'bob', 'bob-pw')).status).toBe('not_in_group');
  });

  it('AD: DOMAIN\\user und UPN werden auf sAMAccountName abgebildet', async () => {
    const cfg = cfgFor('ad', srv.port);
    for (const name of ['alice', 'EXAMPLE\\alice', 'alice@example.com']) {
      const r = await authenticateWithConfig('ad', cfg, name, 'alice-pw');
      expect(r.status).toBe('ok');
      if (r.status === 'ok') expect(r.user.username).toBe('alice');
    }
  });

  it('falsches Service-Passwort → Fehler (Konfigurationsproblem, kein „falsches Passwort“)', async () => {
    const cfg = cfgFor('ldap', srv.port, { bindPassword: 'falsch' });
    await expect(authenticateWithConfig('ldap', cfg, 'alice', 'alice-pw')).rejects.toThrow(/Service-Bind/);
  });

  it('ohne Bind DN: anonyme Suche (sofern Server sie erlaubt)', async () => {
    const cfg = cfgFor('ldap', srv.port, { bindDn: '', bindPassword: null });
    // Testserver verbietet anonyme Suche → technischer Fehler
    await expect(authenticateWithConfig('ldap', cfg, 'alice', 'alice-pw')).rejects.toThrow();
    const anon = await startServer({ tls: CERT!, allowAnonymous: true });
    try {
      const r = await authenticateWithConfig('ldap', cfgFor('ldap', anon.port, { bindDn: '', bindPassword: null }), 'alice', 'alice-pw');
      expect(r.status).toBe('ok');
      expect(anon.binds.map((b) => b.dn)).toEqual(['uid=alice,ou=people,dc=example,dc=com']);
    } finally {
      await anon.close();
    }
  });

  it('nicht vertrauenswürdiges Zertifikat wird abgelehnt', async () => {
    const cfg = cfgFor('ldap', srv.port, { caCert: '' });
    await expect(authenticateWithConfig('ldap', cfg, 'alice', 'alice-pw')).rejects.toThrow();
    const cfg2 = cfgFor('ldap', srv.port, { caCert: OTHER_CERT!.cert });
    await expect(authenticateWithConfig('ldap', cfg2, 'alice', 'alice-pw')).rejects.toThrow();
    expect(srv.binds).toHaveLength(0);
  });

  it('Hostname muss zum Zertifikat passen', async () => {
    const cfg = cfgFor('ldap', srv.port, { host: '127.0.0.1' });
    await expect(authenticateWithConfig('ldap', cfg, 'alice', 'alice-pw')).rejects.toThrow();
    expect(srv.binds).toHaveLength(0);
  });

  it('Verbindungstest: alle Schritte erfolgreich, keine Passwörter in Meldungen', async () => {
    const result = await testLdapConnection('ldap', cfgFor('ldap', srv.port), { username: 'alice', password: 'alice-pw' });
    expect(result.steps.map((s) => s.name)).toEqual([
      'Konfiguration',
      'Verbindung (TCP)',
      'TLS / Zertifikat',
      'Service-Bind',
      'Suche Base DN',
      'Benutzer-Anmeldung',
    ]);
    expect(result.ok).toBe(true);
    const text = JSON.stringify(result);
    expect(text).not.toContain(SERVICE_PW);
    expect(text).not.toContain('alice-pw');
  });

  it('Verbindungstest: Zertifikatsfehler, falscher Bind, falscher Base DN, falsches Passwort', async () => {
    let r = await testLdapConnection('ldap', cfgFor('ldap', srv.port, { caCert: '' }));
    expect(r.ok).toBe(false);
    expect(r.steps.at(-1)).toMatchObject({ name: 'TLS / Zertifikat', ok: false });
    expect(r.steps.at(-1)?.message).toMatch(/Zertifikat|CA/);

    r = await testLdapConnection('ldap', cfgFor('ldap', srv.port, { bindPassword: 'Svc-wrong-99' }));
    expect(r.steps.at(-1)).toMatchObject({ name: 'Service-Bind', ok: false });
    expect(JSON.stringify(r)).not.toContain('Svc-wrong-99');

    r = await testLdapConnection('ldap', cfgFor('ldap', srv.port, { bindPassword: null }));
    expect(r.steps.at(-1)).toMatchObject({ name: 'Service-Bind', ok: false });

    r = await testLdapConnection('ldap', cfgFor('ldap', srv.port, { baseDn: 'dc=nicht,dc=da' }));
    expect(r.steps.at(-1)).toMatchObject({ name: 'Suche Base DN', ok: false });

    r = await testLdapConnection('ldap', cfgFor('ldap', srv.port), { username: 'alice', password: 'Xy-wrong-77' });
    expect(r.ok).toBe(false);
    expect(r.steps.at(-1)).toMatchObject({ name: 'Benutzer-Anmeldung', ok: false });
    expect(JSON.stringify(r)).not.toContain('Xy-wrong-77');

    r = await testLdapConnection('ldap', cfgFor('ldap', srv.port), { username: 'alice', password: '' });
    expect(r.steps.at(-1)).toMatchObject({ name: 'Benutzer-Anmeldung', ok: false });
  });
});

// ---------------------------------------------------------------------------
// Datenbank: Konfiguration speichern/laden, Admin-Routen, Login-Integration
// ---------------------------------------------------------------------------

async function dbAvailable(): Promise<boolean> {
  try {
    const { db } = await import('../src/server/db');
    const { raw, rawSql } = await import('./rawdb');
    await rawSql('select 1');
    return true;
  } catch {
    return false;
  }
}

const DB_OK = await dbAvailable();

/** createApp() des Backend-Agents, sofern vorhanden und ladbar (sonst wird der Integrationstest übersprungen). */
async function loadApp(): Promise<{ createApp: () => any } | null> {
  if (!existsSync(join(import.meta.dirname, '../src/server/app.ts'))) return null;
  try {
    const mod: any = await import('../src/server/app');
    return typeof mod.createApp === 'function' ? mod : null;
  } catch {
    return null;
  }
}
const APP = DB_OK ? await loadApp() : null;

describe.skipIf(!DB_OK)('Konfiguration in der Datenbank (Tabellen test_*)', () => {
  let srv: ServerHandle | null = null;

  beforeAll(async () => {
    const { tbl } = await import('../src/server/db');
    expect(tbl('ldap_settings')).toBe('test_ldap_settings');
    const { initCrypto } = await import('../src/server/crypto');
    initCrypto();
    const { runMigrations } = await import('../src/server/db/migrate');
    await runMigrations();
    const { db } = await import('../src/server/db');
    const { raw, rawSql } = await import('./rawdb');
    await raw(tbl('ldap_settings')).del();
    if (CERT) srv = await startServer({ tls: CERT });
  });

  afterAll(async () => {
    const { db, tbl } = await import('../src/server/db');
    const { raw } = await import('./rawdb');
    await raw(tbl('ldap_settings')).del();
    await srv?.close();
  });

  it('speichert verschlüsselt und lädt wieder (Passwort nie in der Ansicht)', async () => {
    const { saveLdapConfig, getLdapConfig, getLdapConfigView, isDirectoryLoginEnabled } = await import('../src/server/ldap/config');
    const { db, tbl } = await import('../src/server/db');
    const { raw } = await import('./rawdb');

    expect(await getLdapConfig('ldap')).toBeNull();
    const empty = await getLdapConfigView('ldap');
    expect(empty).toMatchObject({ enabled: false, port: 636, security: 'ldaps', usernameAttribute: 'uid', hasBindPassword: false, updatedAt: null });
    expect((await getLdapConfigView('ad')).userFilter).toBe('(&(objectClass=user)(sAMAccountName={{username}}))');
    expect(await isDirectoryLoginEnabled('ldap')).toBe(false);

    const input = { ...cfgFor('ldap', 10636), bindPassword: 'geheim-123', groupFilter: 'memberOf=cn=x,dc=example,dc=com' };
    const { view, passwordChange } = await saveLdapConfig('ldap', input, null);
    expect(passwordChange).toBe('set');
    expect(view.hasBindPassword).toBe(true);
    expect(view.groupFilter).toBe('(memberOf=cn=x,dc=example,dc=com)');
    expect(JSON.stringify(view)).not.toContain('geheim-123');
    expect(view).not.toHaveProperty('bindPassword');

    const row = await raw(tbl('ldap_settings')).where({ kind: 'ldap' }).first();
    expect(row.config_json).not.toContain('geheim');
    expect(row.bind_password_enc).toMatch(/^s1\./);
    expect(row.bind_password_enc).not.toContain('geheim');

    const loaded = await getLdapConfig('ldap');
    expect(loaded?.bindPassword).toBe('geheim-123');
    expect(loaded?.host).toBe('localhost');
    expect(await isDirectoryLoginEnabled('ldap')).toBe(true);

    // AAD bindet an kind: Chiffrat von "ldap" unter "ad" ist nicht entschlüsselbar
    await raw(tbl('ldap_settings')).insert({ kind: 'ad', enabled: false, config_json: '{}', bind_password_enc: row.bind_password_enc });
    expect((await getLdapConfig('ad'))?.bindPassword).toBeNull();
    await raw(tbl('ldap_settings')).where({ kind: 'ad' }).del();

    // undefined = unverändert
    await saveLdapConfig('ldap', { ...input, bindPassword: undefined, port: 1636 }, null);
    expect((await getLdapConfig('ldap'))?.bindPassword).toBe('geheim-123');
    expect((await getLdapConfig('ldap'))?.port).toBe(1636);
    // '' = löschen
    const cleared = await saveLdapConfig('ldap', { ...input, bindPassword: '' }, null);
    expect(cleared.passwordChange).toBe('cleared');
    expect(cleared.view.hasBindPassword).toBe(false);
    expect((await getLdapConfig('ldap'))?.bindPassword).toBeNull();
  });

  it('Admin-Router: GET/PUT/Test mit Validierung und ohne Passwortrückgabe', async () => {
    const { ldapAdminRouter } = await import('../src/server/ldap/routes');
    const hono = new Hono<any>();
    hono.use('*', async (c, next) => {
      c.set('ctx', { ip: '127.0.0.1', user: { id: 1, username: 'admin', email: 'a@b.c', role: 'admin', authSource: 'local' } });
      await next();
    });
    hono.route('/api/admin/ldap', ldapAdminRouter);
    hono.onError((err: any, c) =>
      err instanceof AppError
        ? c.json({ error: { code: err.code, message: err.message, details: err.details } }, err.status as 400)
        : c.json({ error: { code: 'INTERNAL', message: String(err?.message) } }, 500),
    );
    const app = getRequestListener(hono.fetch);

    const get = await request(app).get('/api/admin/ldap');
    expect(get.status).toBe(200);
    expect(get.body).toHaveProperty('ldap');
    expect(get.body).toHaveProperty('ad');
    expect(JSON.stringify(get.body)).not.toMatch(/bindPassword"/);

    expect((await request(app).get('/api/admin/ldap/xyz/test')).status).toBe(404);
    expect((await request(app).put('/api/admin/ldap/xyz').send({})).status).toBe(404);

    const bad = await request(app).put('/api/admin/ldap/ldap').send({ ...cfgFor('ldap', 636), host: 'ldap://evil' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');

    const port = srv?.port ?? 636;
    const { bindPassword: _bp, ...cfgNoPw } = cfgFor('ldap', port);
    const put = await request(app)
      .put('/api/admin/ldap/ldap')
      .send({ ...cfgNoPw, bindPassword: SERVICE_PW });
    expect(put.status).toBe(200);
    expect(put.body.hasBindPassword).toBe(true);
    expect(JSON.stringify(put.body)).not.toContain(SERVICE_PW);

    const { db, tbl } = await import('../src/server/db');
    const { raw } = await import('./rawdb');
    const logs = await raw(tbl('audit_logs')).whereIn('action', ['ldap.update']).orderBy('id', 'desc').limit(1);
    expect(logs[0]).toBeTruthy();
    expect(String(logs[0].details)).not.toContain(SERVICE_PW);

    if (srv) {
      // Gespeicherte Konfiguration testen
      const t1 = await request(app).post('/api/admin/ldap/ldap/test').send({ username: 'alice', password: 'alice-pw' });
      expect(t1.status).toBe(200);
      expect(t1.body.ok).toBe(true);
      // Ungespeicherte Konfiguration ohne Passwort, gleicher Host → gespeichertes Passwort wird verwendet
      const t2 = await request(app).post('/api/admin/ldap/ldap/test').send({ config: cfgNoPw });
      expect(t2.body.ok).toBe(true);
      // Anderer Host → gespeichertes Passwort wird NICHT verwendet (Pass-back-Schutz)
      const t3 = await request(app).post('/api/admin/ldap/ldap/test').send({ config: { ...cfgNoPw, host: '127.0.0.1' } });
      expect(t3.body.ok).toBe(false);
      const t4 = await request(app).post('/api/admin/ldap/ldap/test').send({ config: { ...cfgNoPw, bindDn: 'cn=other,dc=example,dc=com' } });
      expect(t4.body.steps.find((s: any) => s.name === 'Service-Bind')).toMatchObject({ ok: false });
      const testLogs = await raw(tbl('audit_logs')).where('action', 'ldap.test').orderBy('id', 'desc').limit(4);
      expect(testLogs.length).toBeGreaterThan(0);
      for (const l of testLogs) {
        expect(String(l.details)).not.toContain('alice-pw');
        expect(String(l.details)).not.toContain(SERVICE_PW);
      }
    }
  });

  it.skipIf(!CERT)('ldapAuthenticate: aktiv/inaktiv, Fehler → LDAP_UNAVAILABLE', async () => {
    const { saveLdapConfig } = await import('../src/server/ldap/config');
    const { ldapAuthenticate } = await import('../src/server/ldap/auth');
    await saveLdapConfig('ldap', { ...cfgFor('ldap', srv!.port), bindPassword: SERVICE_PW }, null);
    expect(await ldapAuthenticate('ldap', 'alice', 'alice-pw')).toMatchObject({ username: 'alice', email: 'alice@example.com' });
    expect(await ldapAuthenticate('ldap', 'alice', 'falsch')).toBeNull();
    expect(await ldapAuthenticate('ldap', 'alice', '')).toBeNull();
    expect(await ldapAuthenticate('ldap', '*', 'alice-pw')).toBeNull();

    await saveLdapConfig('ldap', { ...cfgFor('ldap', srv!.port), bindPassword: undefined, enabled: false }, null);
    expect(await ldapAuthenticate('ldap', 'alice', 'alice-pw')).toBeNull();

    await saveLdapConfig('ldap', { ...cfgFor('ldap', 1), bindPassword: undefined, timeoutMs: 1000 }, null);
    const err = await ldapAuthenticate('ldap', 'alice', 'alice-pw').catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ status: 503, code: 'LDAP_UNAVAILABLE', message: 'Verzeichnisdienst nicht erreichbar.' });
  });

  // Integration mit der Login-Route des Backend-Agents (nur wenn createApp existiert)
  it.skipIf(!CERT || !APP)('Login über LDAP legt Benutzer als „user“ an – nie admin, auch als erster Benutzer', async () => {
    const { saveLdapConfig } = await import('../src/server/ldap/config');
    const { db, tbl } = await import('../src/server/db');
    const { raw } = await import('./rawdb');
    const { makeApp } = await import('./helpers');
    const app = makeApp();
    await saveLdapConfig('ldap', { ...cfgFor('ldap', srv!.port), bindPassword: SERVICE_PW }, null);

    // Leere Benutzertabelle simulieren (nur test_-Tabellen!)
    await raw(tbl('sessions')).del();
    await raw(tbl('audit_logs')).del();
    for (const t of ['work_intervals', 'work_entries', 'absences', 'user_settings', 'encryption_keys']) await raw(tbl(t)).del();
    await raw(tbl('users')).del();
    await raw(tbl('app_settings')).where({ id: 1 }).update({ admin_initialized: 0 });

    const agent = request.agent(app);
    const csrf = await agent.get('/api/auth/csrf');
    const token = csrf.body.csrfToken;
    const login = await agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', token)
      .set('Origin', 'http://localhost:5173')
      .send({ username: 'alice', password: 'alice-pw', method: 'ldap' });
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ username: 'alice', role: 'user', authSource: 'ldap' });
    const row = await raw(tbl('users')).where({ username_lower: 'alice' }).first();
    expect(row.password_hash).toBeNull();
    expect(row.auth_source).toBe('ldap');

    const wrong = await request(app)
      .post('/api/auth/login')
      .set('Cookie', csrf.headers['set-cookie'])
      .set('X-CSRF-Token', token)
      .set('Origin', 'http://localhost:5173')
      .send({ username: 'alice', password: '', method: 'ldap' });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
  });
});
