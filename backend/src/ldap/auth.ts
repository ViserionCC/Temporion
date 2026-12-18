/**
 * Anmeldung gegen LDAP / Active Directory.
 *
 * Ablauf (`authenticateWithConfig`):
 *  1. Eingaben prüfen – leere Passwörter werden IMMER abgelehnt (Schutz vor "unauthenticated bind":
 *     ein Simple Bind mit DN + leerem Passwort gilt bei vielen Servern als erfolgreich/anonym).
 *  2. Verschlüsselte Verbindung (LDAPS oder StartTLS, siehe client.ts).
 *  3. Service-Bind mit Bind DN + Bind-Passwort. Ist KEIN Bind DN konfiguriert, wird anonym gesucht
 *     (nur sinnvoll, wenn der Server anonyme Suche erlaubt; AD erlaubt das standardmäßig nicht).
 *  4. Suche ab Base DN (Scope sub) mit dem Benutzerfilter; `{{username}}` wird durch den nach
 *     RFC 4515 maskierten Anmeldenamen ersetzt. Es muss GENAU ein Eintrag gefunden werden.
 *  5. Optionaler Gruppenfilter – Semantik: Der Benutzer muss Benutzerfilter UND Gruppenfilter erfüllen.
 *     a) ohne Platzhalter (z. B. `(memberOf=CN=Zeiterfassung,OU=Gruppen,DC=firma,DC=local)`):
 *        wird auf den gefundenen Benutzereintrag angewendet (Suche Scope base auf dessen DN) –
 *        entspricht `(&<Benutzerfilter><Gruppenfilter>)`.
 *     b) mit `{{dn}}` (z. B. `(&(objectClass=groupOfNames)(cn=zeiterfassung)(member={{dn}}))`):
 *        Suche ab Base DN nach mindestens einem Gruppeneintrag, `{{dn}}` = maskierter Benutzer-DN
 *        (für OpenLDAP ohne memberOf-Overlay).
 *  6. Bind als Benutzer-DN mit dem eingegebenen Passwort = eigentliche Passwortprüfung.
 *
 * Active Directory: Eingaben `FIRMA\max` und `max@firma.local` werden auf `max` reduziert,
 * d. h. `{{username}}` ist bei AD immer der Kurzname (sAMAccountName). Domänen-Teil wird ignoriert,
 * gesucht wird ausschließlich unterhalb des konfigurierten Base DN.
 *
 * Sicherheit: Passwörter werden nie geloggt. LDAP-Benutzer werden durch dieses Modul nicht angelegt;
 * die Login-Route legt sie ausschließlich mit Rolle `user` an – nie automatisch `admin`.
 */
import { InvalidCredentialsError, NoSuchObjectError, ResultCodeError, SizeLimitExceededError, type Entry } from 'ldapts';
import type { LdapKind } from '@azb/shared';
import { AppError } from '../errors';
import { SecureLdapConnection, isConnectionFailure } from './client';
import { getLdapConfig, type LdapRuntimeConfig } from './config';
import { errInfo, ldapLog } from './log';

export interface DirectoryUser {
  username: string;
  email: string | null;
  externalId: string;
}

export type AuthOutcome =
  | { status: 'ok'; user: DirectoryUser; dn: string }
  | { status: 'invalid_input' | 'not_found' | 'ambiguous' | 'not_in_group' | 'invalid_password' | 'invalid_username' };

/** Fehler beim Service-Bind (Konfigurationsproblem, nicht Schuld des Benutzers). */
export class LdapServiceBindError extends Error {
  constructor(
    message: string,
    public readonly reason: 'missing_password' | 'invalid_credentials' | 'other',
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'LdapServiceBindError';
  }
}

const MAX_LOGIN_LENGTH = 256;

/**
 * Maskiert einen Wert für die Verwendung in einem LDAP-Suchfilter (RFC 4515):
 * `\` → `\5c`, `*` → `\2a`, `(` → `\28`, `)` → `\29`, NUL → `\00`.
 */
export function escapeFilterValue(value: string): string {
  return value.replace(/[\\*()\u0000]/g, (ch) => `\\${ch.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

/**
 * Normalisiert den eingegebenen Anmeldenamen. `null` = unzulässig.
 * AD: `DOMÄNE\name` und `name@domäne` → `name`.
 */
export function normalizeLoginName(kind: LdapKind, input: string): string | null {
  if (typeof input !== 'string') return null;
  let name = input.normalize('NFC').trim();
  if (!name || name.length > MAX_LOGIN_LENGTH) return null;
  // Steuerzeichen (inkl. NUL, Zeilenumbrüche) sind in Anmeldenamen nie zulässig.
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  if (kind === 'ad') {
    const bs = name.lastIndexOf('\\');
    if (bs >= 0) name = name.slice(bs + 1);
    const at = name.indexOf('@');
    if (at >= 0) name = name.slice(0, at);
    name = name.trim();
    if (!name) return null;
  }
  return name;
}

/** Attribut case-insensitiv aus einem Sucheintrag lesen (erster Wert). */
function attr(entry: Entry, name: string): string | Buffer | undefined {
  const key = Object.keys(entry).find((k) => k.toLowerCase() === name.toLowerCase());
  if (!key) return undefined;
  const v = entry[key];
  const first = Array.isArray(v) ? v[0] : v;
  return first === undefined || first === null ? undefined : first;
}

function attrString(entry: Entry, name: string): string | undefined {
  const v = attr(entry, name);
  if (v === undefined) return undefined;
  return Buffer.isBuffer(v) ? v.toString('utf8') : String(v);
}

/** objectGUID (16 Byte, little-endian Mixed Format) → `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` */
export function formatObjectGuid(buf: Buffer): string | null {
  if (buf.length !== 16) return null;
  const h = (b: Buffer) => b.toString('hex');
  const le = (start: number, len: number) => h(Buffer.from(buf.subarray(start, start + len)).reverse());
  return `${le(0, 4)}-${le(4, 2)}-${le(6, 2)}-${h(buf.subarray(8, 10))}-${h(buf.subarray(10, 16))}`;
}

function externalIdOf(entry: Entry): string {
  const guid = attr(entry, 'objectGUID');
  if (guid !== undefined) {
    const buf = Buffer.isBuffer(guid) ? guid : Buffer.from(String(guid), 'binary');
    const formatted = formatObjectGuid(buf);
    if (formatted) return `guid:${formatted}`;
  }
  const uuid = attrString(entry, 'entryUUID');
  if (uuid && uuid.trim()) return `uuid:${uuid.trim().toLowerCase()}`;
  return `dn:${entry.dn.toLowerCase()}`;
}

function isResultCode(err: unknown): err is ResultCodeError {
  return err instanceof ResultCodeError || (typeof (err as { code?: unknown })?.code === 'number' && !isConnectionFailure(err));
}

/** Service-Bind bzw. anonyme Sitzung herstellen. */
export async function serviceBind(conn: SecureLdapConnection, cfg: LdapRuntimeConfig): Promise<void> {
  if (!cfg.bindDn) return; // anonyme Suche (dokumentiert)
  if (!cfg.bindPassword) {
    throw new LdapServiceBindError('Für den Bind DN ist kein Passwort hinterlegt.', 'missing_password');
  }
  try {
    await conn.bind(cfg.bindDn, cfg.bindPassword);
  } catch (err) {
    if (err instanceof InvalidCredentialsError) {
      throw new LdapServiceBindError('Service-Bind fehlgeschlagen: Bind DN oder Passwort falsch.', 'invalid_credentials', err);
    }
    if (isResultCode(err)) throw new LdapServiceBindError('Service-Bind fehlgeschlagen.', 'other', err);
    throw err;
  }
}

/**
 * Prüft Benutzername/Passwort mit einer konkreten Konfiguration (ohne Datenbankzugriff).
 * Wirft bei Verbindungs-/Konfigurationsfehlern (LdapConnectionError, LdapServiceBindError, …).
 */
export async function authenticateWithConfig(
  kind: LdapKind,
  cfg: LdapRuntimeConfig,
  username: string,
  password: string,
): Promise<AuthOutcome> {
  const login = normalizeLoginName(kind, username);
  // Leeres Passwort NIE an den Server senden (unauthenticated bind ⇒ "erfolgreich").
  if (!login || typeof password !== 'string' || password.length === 0) return { status: 'invalid_input' };

  const conn = await SecureLdapConnection.open(cfg);
  try {
    await serviceBind(conn, cfg);

    const filter = cfg.userFilter.split('{{username}}').join(escapeFilterValue(login));
    let entries: Entry[];
    try {
      const res = await conn.search(cfg.baseDn, {
        scope: 'sub',
        filter,
        sizeLimit: 2,
        attributes: [cfg.usernameAttribute, cfg.emailAttribute, 'objectGUID', 'entryUUID'],
        explicitBufferAttributes: ['objectGUID'],
      });
      entries = res.searchEntries.filter((e) => typeof e.dn === 'string' && e.dn.length > 0);
    } catch (err) {
      if (err instanceof SizeLimitExceededError) return { status: 'ambiguous' };
      if (err instanceof NoSuchObjectError) return { status: 'not_found' };
      throw err;
    }
    if (entries.length === 0) return { status: 'not_found' };
    if (entries.length > 1) return { status: 'ambiguous' };
    const entry = entries[0];

    if (cfg.groupFilter) {
      const inGroup = await checkGroup(conn, cfg, entry.dn);
      if (!inGroup) return { status: 'not_in_group' };
    }

    try {
      await conn.bind(entry.dn, password);
    } catch (err) {
      // 49 invalidCredentials (AD: auch gesperrt/abgelaufen/deaktiviert), sonstige Ergebniscodes
      // (z. B. 53 unwillingToPerform bei Passwortrichtlinien) ⇒ Anmeldung fehlgeschlagen.
      if (err instanceof InvalidCredentialsError || isResultCode(err)) return { status: 'invalid_password' };
      throw err;
    }

    const rawName = attrString(entry, cfg.usernameAttribute);
    const dirName = rawName?.normalize('NFC').trim();
    if (!dirName || dirName.length > 64 || /[\u0000-\u001f\u007f]/.test(dirName)) {
      ldapLog.warn({ kind, attribute: cfg.usernameAttribute }, 'Benutzernamen-Attribut fehlt oder ist ungültig');
      return { status: 'invalid_username' };
    }
    const mailRaw = attrString(entry, cfg.emailAttribute)?.trim();
    const email = mailRaw && mailRaw.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(mailRaw) ? mailRaw : null;

    return { status: 'ok', dn: entry.dn, user: { username: dirName, email, externalId: externalIdOf(entry) } };
  } finally {
    await conn.close();
  }
}

async function checkGroup(conn: SecureLdapConnection, cfg: LdapRuntimeConfig, userDn: string): Promise<boolean> {
  try {
    if (cfg.groupFilter.includes('{{dn}}')) {
      const filter = cfg.groupFilter.split('{{dn}}').join(escapeFilterValue(userDn));
      const res = await conn.search(cfg.baseDn, { scope: 'sub', filter, sizeLimit: 1, attributes: ['1.1'] });
      return res.searchEntries.length > 0;
    }
    const res = await conn.search(userDn, { scope: 'base', filter: cfg.groupFilter, attributes: ['1.1'] });
    return res.searchEntries.length > 0;
  } catch (err) {
    if (err instanceof SizeLimitExceededError) return true; // mindestens ein Treffer
    if (err instanceof NoSuchObjectError) return false;
    throw err;
  }
}

/**
 * Prüft Anmeldedaten gegen den konfigurierten Verzeichnisdienst `kind`.
 * @returns Benutzerdaten oder `null` (falsche Zugangsdaten, unbekannt, nicht in Gruppe, deaktiviert).
 * @throws AppError(503, 'LDAP_UNAVAILABLE') bei Verbindungs- oder Konfigurationsfehlern.
 */
export async function ldapAuthenticate(
  kind: LdapKind,
  username: string,
  password: string,
): Promise<DirectoryUser | null> {
  if (typeof password !== 'string' || password.length === 0) return null;
  if (normalizeLoginName(kind, username) === null) return null;
  const cfg = await getLdapConfig(kind);
  if (!cfg || !cfg.enabled || !cfg.host || !cfg.baseDn) return null;
  let outcome: AuthOutcome;
  try {
    outcome = await authenticateWithConfig(kind, cfg, username, password);
  } catch (err) {
    ldapLog.warn({ kind, err: errInfo(err) }, 'Verzeichnisdienst-Anmeldung technisch fehlgeschlagen');
    throw new AppError(503, 'LDAP_UNAVAILABLE', 'Verzeichnisdienst nicht erreichbar.');
  }
  if (outcome.status === 'ok') return outcome.user;
  ldapLog.info({ kind, result: outcome.status }, 'Verzeichnisdienst-Anmeldung abgelehnt');
  return null;
}
