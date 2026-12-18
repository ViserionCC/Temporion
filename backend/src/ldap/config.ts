/**
 * LDAP/AD-Konfiguration: Defaults, Validierung (zod) und Persistenz in `ldap_settings`.
 *
 * - `config_json` enthält die LdapConfig OHNE `enabled` (eigene Spalte) und OHNE Passwort.
 * - Das Bind-Passwort liegt ausschließlich verschlüsselt in `bind_password_enc`
 *   (`systemEncrypt(pw, 'ldap_settings:<kind>')`) und wird nie über die API zurückgegeben.
 */
import { isIP } from 'node:net';
import { z } from 'zod';
import type { LdapConfig, LdapConfigInput, LdapConfigView, LdapKind } from '@azb/shared';
import { db, tbl } from '../db/knex';
import { systemDecrypt, systemEncrypt } from '../crypto';
import { errInfo, ldapLog } from './log';

export const LDAP_KINDS: readonly LdapKind[] = ['ldap', 'ad'] as const;

export function isLdapKind(v: unknown): v is LdapKind {
  return v === 'ldap' || v === 'ad';
}

/** Konfiguration inkl. entschlüsseltem Bind-Passwort – nur serverintern verwenden! */
export type LdapRuntimeConfig = LdapConfig & { bindPassword: string | null };

const DEFAULTS: Record<LdapKind, LdapConfig> = {
  ldap: {
    enabled: false,
    host: '',
    port: 636,
    security: 'ldaps',
    rejectUnauthorized: true,
    caCert: '',
    baseDn: '',
    bindDn: '',
    userFilter: '(&(objectClass=inetOrgPerson)(uid={{username}}))',
    usernameAttribute: 'uid',
    emailAttribute: 'mail',
    groupFilter: '',
    timeoutMs: 5000,
  },
  ad: {
    enabled: false,
    host: '',
    port: 636,
    security: 'ldaps',
    rejectUnauthorized: true,
    caCert: '',
    baseDn: '',
    bindDn: '',
    userFilter: '(&(objectClass=user)(sAMAccountName={{username}}))',
    usernameAttribute: 'sAMAccountName',
    emailAttribute: 'mail',
    groupFilter: '',
    timeoutMs: 5000,
  },
};

export function defaultLdapConfig(kind: LdapKind): LdapConfig {
  return { ...DEFAULTS[kind] };
}

// ---------------------------------------------------------------------------
// Validierung
// ---------------------------------------------------------------------------

const HOSTNAME_RE =
  /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

/** Hostname oder IP-Adresse, ohne Schema (ldap://), Port, Pfad oder Benutzerangaben. */
export function isValidHost(host: string): boolean {
  if (!host) return false;
  if (isIP(host) !== 0) return true;
  return HOSTNAME_RE.test(host);
}

/** RDN: Attributtyp (Name oder OID) = Wert (Sonderzeichen mit \ maskiert). */
const RDN = String.raw`\s*(?:[A-Za-z][A-Za-z0-9-]*|\d+(?:\.\d+)*)\s*=\s*(?:\\.|[^,+\\])+`;
const DN_RE = new RegExp(`^${RDN}(?:\\+${RDN})*(?:,${RDN}(?:\\+${RDN})*)*$`);

/** Grobe Prüfung eines Distinguished Name nach RFC 4514 (z. B. `ou=people,dc=firma,dc=local`). */
export function isValidDn(dn: string): boolean {
  return dn.length <= 1024 && DN_RE.test(dn.trim());
}

/**
 * Bind-Name: DN; für Active Directory zusätzlich UPN (`svc@firma.local`) oder
 * Down-Level-Name (`FIRMA\svc`) – AD akzeptiert diese Formen beim Simple Bind.
 */
export function isValidBindName(kind: LdapKind, name: string): boolean {
  if (isValidDn(name)) return true;
  if (kind !== 'ad') return false;
  return /^[^@\s\\]+@[^@\s\\]+$/.test(name) || /^[^\\\s]+\\[^\\\s]+$/.test(name);
}

/** Klammern balanciert? Literal-Klammern in Werten müssen laut RFC 4515 als \28/\29 maskiert sein. */
export function parenthesesBalanced(filter: string): boolean {
  let depth = 0;
  for (let i = 0; i < filter.length; i++) {
    const ch = filter[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/** Filter in Klammern einschließen, falls nötig (`memberOf=…` → `(memberOf=…)`). */
export function normalizeFilter(filter: string): string {
  const f = filter.trim();
  if (!f) return '';
  return f.startsWith('(') ? f : `(${f})`;
}

const ATTR_RE = /^(?:[A-Za-z][A-Za-z0-9-]{0,63}|\d+(?:\.\d+){1,30})$/;

const configShape = z.object({
  enabled: z.boolean({ error: 'Feld „Aktiviert“ fehlt.' }),
  host: z.string().trim().max(253, 'Host ist zu lang.'),
  port: z.coerce
    .number({ error: 'Port muss eine Zahl sein.' })
    .int('Port muss eine ganze Zahl sein.')
    .min(1, 'Port muss zwischen 1 und 65535 liegen.')
    .max(65535, 'Port muss zwischen 1 und 65535 liegen.'),
  security: z.enum(['ldaps', 'starttls'], {
    error: 'Nur verschlüsselte Verbindungen (LDAPS oder StartTLS) sind erlaubt.',
  }),
  rejectUnauthorized: z.boolean().default(true),
  caCert: z
    .string()
    .max(65536, 'CA-Zertifikat ist zu groß.')
    .default('')
    .refine((v) => v.trim() === '' || v.includes('-----BEGIN CERTIFICATE-----'), {
      message: 'CA-Zertifikat muss im PEM-Format vorliegen (-----BEGIN CERTIFICATE-----).',
    }),
  baseDn: z.string().trim().max(1024, 'Base DN ist zu lang.'),
  bindDn: z.string().trim().max(1024, 'Bind DN ist zu lang.').default(''),
  userFilter: z.string().trim().min(1, 'Benutzerfilter fehlt.').max(2048, 'Benutzerfilter ist zu lang.'),
  usernameAttribute: z.string().trim().regex(ATTR_RE, 'Ungültiger Attributname für den Benutzernamen.'),
  emailAttribute: z.string().trim().regex(ATTR_RE, 'Ungültiger Attributname für die E-Mail-Adresse.'),
  groupFilter: z.string().trim().max(2048, 'Gruppenfilter ist zu lang.').default(''),
  timeoutMs: z.coerce
    .number({ error: 'Timeout muss eine Zahl sein.' })
    .int('Timeout muss eine ganze Zahl sein.')
    .min(1000, 'Timeout muss zwischen 1000 und 30000 ms liegen.')
    .max(30000, 'Timeout muss zwischen 1000 und 30000 ms liegen.'),
});

/** Erzeugt das zod-Schema für `LdapConfigInput` (Bind-Name-Regeln hängen von `kind` ab). */
export function ldapConfigInputSchema(kind: LdapKind) {
  return configShape
    .extend({
      bindPassword: z.string().max(1024, 'Bind-Passwort ist zu lang.').optional(),
    })
    .superRefine((c, ctx) => {
      const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
      if (c.host && !isValidHost(c.host)) {
        issue('host', 'Host ungültig – nur Hostname oder IP-Adresse angeben, ohne ldap(s)://, Port oder Pfad.');
      }
      if (c.enabled && !c.host) issue('host', 'Host fehlt.');
      if (c.enabled && !c.baseDn) issue('baseDn', 'Base DN fehlt.');
      if (c.baseDn && !isValidDn(c.baseDn)) issue('baseDn', 'Base DN ist kein gültiger DN (z. B. dc=firma,dc=local).');
      if (c.bindDn && !isValidBindName(kind, c.bindDn)) {
        issue(
          'bindDn',
          kind === 'ad'
            ? 'Bind DN ungültig (DN, benutzer@domäne oder DOMÄNE\\benutzer).'
            : 'Bind DN ist kein gültiger DN (z. B. cn=readonly,dc=firma,dc=local).',
        );
      }
      if (!c.userFilter.includes('{{username}}')) issue('userFilter', 'Benutzerfilter muss {{username}} enthalten.');
      if (!c.userFilter.startsWith('(') || !c.userFilter.endsWith(')') || !parenthesesBalanced(c.userFilter)) {
        issue('userFilter', 'Benutzerfilter muss in Klammern stehen und balancierte Klammern haben.');
      }
      if (c.groupFilter) {
        if (!parenthesesBalanced(c.groupFilter)) issue('groupFilter', 'Gruppenfilter hat unbalancierte Klammern.');
        if (c.groupFilter.includes('{{username}}')) {
          issue('groupFilter', 'Im Gruppenfilter ist nur der Platzhalter {{dn}} erlaubt.');
        }
      }
    });
}

export type ParsedLdapConfigInput = z.infer<ReturnType<typeof ldapConfigInputSchema>>;

/** Wandelt validierte Eingabe in eine reine LdapConfig (ohne Passwort, Filter normalisiert). */
export function toLdapConfig(input: LdapConfig | ParsedLdapConfigInput): LdapConfig {
  return {
    enabled: !!input.enabled,
    host: input.host.trim(),
    port: input.port,
    security: input.security,
    rejectUnauthorized: input.rejectUnauthorized !== false,
    caCert: (input.caCert ?? '').trim(),
    baseDn: input.baseDn.trim(),
    bindDn: (input.bindDn ?? '').trim(),
    userFilter: input.userFilter.trim(),
    usernameAttribute: input.usernameAttribute.trim(),
    emailAttribute: input.emailAttribute.trim(),
    groupFilter: normalizeFilter(input.groupFilter ?? ''),
    timeoutMs: input.timeoutMs,
  };
}

// ---------------------------------------------------------------------------
// Persistenz
// ---------------------------------------------------------------------------

interface LdapSettingsRow {
  kind: LdapKind;
  enabled: number | boolean;
  config_json: string | null;
  bind_password_enc: string | null;
  updated_at: Date | string | null;
  updated_by: number | null;
}

const aad = (kind: LdapKind) => `ldap_settings:${kind}`;

async function readRow(kind: LdapKind): Promise<LdapSettingsRow | null> {
  const row = await db<LdapSettingsRow>(tbl('ldap_settings')).where({ kind }).first();
  return (row as LdapSettingsRow | undefined) ?? null;
}

function rowToConfig(kind: LdapKind, row: LdapSettingsRow): LdapConfig {
  let stored: Partial<LdapConfig> = {};
  try {
    stored = row.config_json ? (JSON.parse(row.config_json) as Partial<LdapConfig>) : {};
  } catch {
    ldapLog.error({ kind }, 'ldap_settings.config_json ist kein gültiges JSON – Defaults werden verwendet');
  }
  const base = defaultLdapConfig(kind);
  const merged: LdapConfig = { ...base };
  for (const key of Object.keys(base) as (keyof LdapConfig)[]) {
    const v = stored[key];
    if (v !== undefined && v !== null && typeof v === typeof base[key]) (merged as unknown as Record<string, unknown>)[key] = v;
  }
  merged.enabled = !!row.enabled;
  return merged;
}

function toIso(v: Date | string | null): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Gespeicherte Konfiguration inkl. entschlüsseltem Bind-Passwort (nur serverintern).
 * `null`, wenn für `kind` noch nichts gespeichert wurde.
 */
export async function getLdapConfig(kind: LdapKind): Promise<LdapRuntimeConfig | null> {
  const row = await readRow(kind);
  if (!row) return null;
  let bindPassword: string | null = null;
  if (row.bind_password_enc) {
    try {
      bindPassword = systemDecrypt(row.bind_password_enc, aad(kind));
    } catch (err) {
      ldapLog.error({ kind, err: errInfo(err) }, 'Bind-Passwort konnte nicht entschlüsselt werden');
    }
  }
  return { ...rowToConfig(kind, row), bindPassword };
}

/** Ansicht für die Admin-Oberfläche: nie mit Passwort, stattdessen `hasBindPassword`. */
export async function getLdapConfigView(kind: LdapKind): Promise<LdapConfigView> {
  const row = await readRow(kind);
  if (!row) return { ...defaultLdapConfig(kind), hasBindPassword: false, updatedAt: null };
  return {
    ...rowToConfig(kind, row),
    hasBindPassword: !!row.bind_password_enc,
    updatedAt: toIso(row.updated_at),
  };
}

export type BindPasswordChange = 'unchanged' | 'set' | 'cleared';

/**
 * Speichert die Konfiguration. `bindPassword`: undefined = unverändert, '' = löschen, sonst setzen.
 * Erwartet bereits validierte Eingabe (siehe `ldapConfigInputSchema`).
 */
export async function saveLdapConfig(
  kind: LdapKind,
  input: LdapConfigInput | ParsedLdapConfigInput,
  updatedBy: number | null,
): Promise<{ view: LdapConfigView; passwordChange: BindPasswordChange }> {
  const cfg = toLdapConfig(input);
  const { enabled, ...jsonPart } = cfg;
  const data: Record<string, unknown> = {
    kind,
    enabled,
    config_json: JSON.stringify(jsonPart),
    updated_at: db.fn.now(),
    updated_by: updatedBy,
  };
  let passwordChange: BindPasswordChange = 'unchanged';
  if (input.bindPassword !== undefined) {
    if (input.bindPassword === '') {
      data.bind_password_enc = null;
      passwordChange = 'cleared';
    } else {
      data.bind_password_enc = systemEncrypt(input.bindPassword, aad(kind));
      passwordChange = 'set';
    }
  }
  const t = tbl('ldap_settings');
  await db.transaction(async (trx) => {
    const existing = await trx(t).where({ kind }).forUpdate().first();
    if (existing) {
      const { kind: _k, ...update } = data;
      await trx(t).where({ kind }).update(update);
    } else {
      await trx(t).insert({ bind_password_enc: null, ...data });
    }
  });
  return { view: await getLdapConfigView(kind), passwordChange };
}

/**
 * Für `/api/auth/status` und die Login-Route: Ist die Anmeldung über `kind` aktiv
 * (aktiviert + Host + Base DN gesetzt)? Fehler (z. B. fehlende Tabelle) ⇒ false.
 */
export async function isDirectoryLoginEnabled(kind: LdapKind): Promise<boolean> {
  try {
    const row = await readRow(kind);
    if (!row || !row.enabled) return false;
    const cfg = rowToConfig(kind, row);
    return !!cfg.host && !!cfg.baseDn;
  } catch (err) {
    ldapLog.warn({ kind, err: errInfo(err) }, 'LDAP-Status konnte nicht ermittelt werden');
    return false;
  }
}
