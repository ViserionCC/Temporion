/**
 * Verbindungstest für die Admin-Oberfläche. Liefert nachvollziehbare Einzelschritte mit
 * deutschen Meldungen – niemals Passwörter in Meldungen.
 */
import net from 'node:net';
import tls from 'node:tls';
import { NoSuchObjectError } from 'ldapts';
import type { LdapConfig, LdapKind, LdapTestResult, LdapTestStep } from '@azb/shared';
import { LdapServiceBindError, authenticateWithConfig, serviceBind } from './auth';
import { SecureLdapConnection, buildTlsOptions, describeConnectionError, isConnectionFailure } from './client';
import { isValidDn, isValidHost } from './config';
import { errInfo, ldapLog } from './log';

const STEP = {
  config: 'Konfiguration',
  tcp: 'Verbindung (TCP)',
  tls: 'TLS / Zertifikat',
  bind: 'Service-Bind',
  search: 'Suche Base DN',
  user: 'Benutzer-Anmeldung',
} as const;

function tcpProbe(host: string, port: number, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const sock = net.connect({ host, port });
    const done = (err?: Error) => {
      sock.removeAllListeners();
      sock.destroy();
      if (err) reject(err);
      else resolve(Date.now() - started);
    };
    sock.setTimeout(timeoutMs, () => done(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    sock.once('connect', () => done());
    sock.once('error', (e) => done(e));
  });
}

interface TlsInfo {
  protocol: string | null;
  subject: string;
  issuer: string;
  validTo: string;
  authorized: boolean;
}

function describeCert(sock: tls.TLSSocket): TlsInfo {
  const cert = sock.getPeerCertificate();
  const name = (o: unknown) => {
    const rec = (o ?? {}) as Record<string, string | string[]>;
    const cn = rec.CN;
    return (Array.isArray(cn) ? cn[0] : cn) || Object.values(rec).flat().join(', ') || 'unbekannt';
  };
  return {
    protocol: sock.getProtocol(),
    subject: name(cert?.subject),
    issuer: name(cert?.issuer),
    validTo: cert?.valid_to ? new Date(cert.valid_to).toLocaleDateString('de-AT', { timeZone: 'Europe/Vienna' }) : 'unbekannt',
    authorized: sock.authorized,
  };
}

/** Reiner TLS-Handshake (für ldaps://), um Zertifikatsprobleme gezielt melden zu können. */
function tlsProbe(cfg: LdapConfig): Promise<TlsInfo> {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host: cfg.host, port: cfg.port, ...buildTlsOptions(cfg) });
    const done = (err?: Error, info?: TlsInfo) => {
      sock.removeAllListeners();
      sock.destroy();
      if (err) reject(err);
      else resolve(info!);
    };
    sock.setTimeout(cfg.timeoutMs, () => done(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    sock.once('secureConnect', () => done(undefined, describeCert(sock)));
    sock.once('error', (e) => done(e));
  });
}

function tlsMessage(info: TlsInfo, cfg: LdapConfig): string {
  const verified = info.authorized
    ? 'Zertifikat gültig und vertrauenswürdig'
    : cfg.rejectUnauthorized
      ? 'Zertifikat ungeprüft'
      : 'ACHTUNG: Zertifikatsprüfung ist deaktiviert – nur für Tests verwenden';
  return `${info.protocol ?? 'TLS'} aufgebaut. ${verified}. Zertifikat für „${info.subject}“, ausgestellt von „${info.issuer}“, gültig bis ${info.validTo}.`;
}

/**
 * Testet eine Konfiguration Schritt für Schritt. Bricht beim ersten fehlgeschlagenen Schritt ab.
 * `creds` optional: zusätzlich Anmeldung eines Benutzers prüfen.
 */
export async function testLdapConnection(
  kind: LdapKind,
  config: LdapConfig & { bindPassword: string | null },
  creds?: { username: string; password: string },
): Promise<LdapTestResult> {
  const steps: LdapTestStep[] = [];
  const add = (name: string, ok: boolean, message: string) => {
    steps.push({ name, ok, message });
    return ok;
  };
  const finish = (): LdapTestResult => ({ ok: steps.length > 0 && steps.every((s) => s.ok), steps });

  // 1. Konfiguration
  const problems: string[] = [];
  if (!config.host || !isValidHost(config.host)) problems.push('Host fehlt oder ist ungültig');
  if (!config.baseDn || !isValidDn(config.baseDn)) problems.push('Base DN fehlt oder ist ungültig');
  if (config.security !== 'ldaps' && config.security !== 'starttls') {
    problems.push('nur LDAPS oder StartTLS erlaubt – unverschlüsselte Verbindungen werden abgelehnt');
  }
  if (!config.userFilter?.includes('{{username}}')) problems.push('Benutzerfilter muss {{username}} enthalten');
  if (problems.length) {
    add(STEP.config, false, `Konfiguration unvollständig: ${problems.join('; ')}.`);
    return finish();
  }
  add(
    STEP.config,
    true,
    `${kind === 'ad' ? 'Active Directory' : 'LDAP'} ${config.security === 'ldaps' ? 'über LDAPS' : 'mit StartTLS'} auf ${config.host}:${config.port}.`,
  );

  // 2. TCP
  try {
    const ms = await tcpProbe(config.host, config.port, config.timeoutMs);
    add(STEP.tcp, true, `Verbindung zu ${config.host}:${config.port} hergestellt (${ms} ms).`);
  } catch (err) {
    add(STEP.tcp, false, describeConnectionError(err, config));
    return finish();
  }

  // 3. TLS / Zertifikat (bei StartTLS: Upgrade über die eigentliche LDAP-Verbindung)
  let conn: SecureLdapConnection | null = null;
  try {
    if (config.security === 'ldaps') {
      const info = await tlsProbe(config);
      add(STEP.tls, true, tlsMessage(info, config));
      conn = await SecureLdapConnection.open(config);
    } else {
      conn = await SecureLdapConnection.open(config);
      const sock = conn.socket;
      add(STEP.tls, true, sock ? `StartTLS erfolgreich. ${tlsMessage(describeCert(sock), config)}` : 'StartTLS erfolgreich.');
    }
  } catch (err) {
    ldapLog.info({ kind, err: errInfo(err) }, 'LDAP-Test: TLS fehlgeschlagen');
    add(STEP.tls, false, describeConnectionError(err, config));
    return finish();
  }

  try {
    // 4. Service-Bind
    try {
      await serviceBind(conn, config);
      add(
        STEP.bind,
        true,
        config.bindDn
          ? `Anmeldung als „${config.bindDn}“ erfolgreich.`
          : 'Kein Bind DN konfiguriert – es wird anonym gesucht (Server muss anonyme Suche erlauben).',
      );
    } catch (err) {
      if (err instanceof LdapServiceBindError) add(STEP.bind, false, err.message);
      else if (isConnectionFailure(err)) add(STEP.bind, false, describeConnectionError(err, config));
      else add(STEP.bind, false, `Service-Bind fehlgeschlagen (${errInfo(err).message ?? 'unbekannter Fehler'}).`);
      return finish();
    }

    // 5. Base DN
    try {
      const res = await conn.search(config.baseDn, { scope: 'base', filter: '(objectClass=*)', attributes: ['1.1'] });
      if (res.searchEntries.length === 0) {
        add(STEP.search, false, `Base DN „${config.baseDn}“ nicht gefunden oder keine Leseberechtigung.`);
        return finish();
      }
      add(STEP.search, true, `Base DN „${config.baseDn}“ gefunden.`);
    } catch (err) {
      if (err instanceof NoSuchObjectError) add(STEP.search, false, `Base DN „${config.baseDn}“ existiert nicht.`);
      else if (isConnectionFailure(err)) add(STEP.search, false, describeConnectionError(err, config));
      else add(STEP.search, false, `Suche fehlgeschlagen (${errInfo(err).message ?? 'unbekannter Fehler'}) – Berechtigungen des Bind DN prüfen.`);
      return finish();
    }
  } finally {
    await conn.close();
  }

  // 6. Optional: Benutzer-Anmeldung
  if (creds && (creds.username || creds.password)) {
    try {
      const r = await authenticateWithConfig(kind, config, creds.username ?? '', creds.password ?? '');
      switch (r.status) {
        case 'ok':
          add(
            STEP.user,
            true,
            `Anmeldung als „${r.user.username}“ erfolgreich (${r.user.email ? `E-Mail: ${r.user.email}` : 'keine E-Mail-Adresse im Verzeichnis'}).`,
          );
          break;
        case 'invalid_input':
          add(STEP.user, false, 'Benutzername und Passwort angeben (leere Passwörter werden abgelehnt).');
          break;
        case 'not_found':
          add(STEP.user, false, 'Benutzer nicht gefunden – Benutzerfilter und Base DN prüfen.');
          break;
        case 'ambiguous':
          add(STEP.user, false, 'Der Benutzerfilter liefert mehrere Einträge – Filter eindeutiger formulieren.');
          break;
        case 'not_in_group':
          add(STEP.user, false, 'Benutzer gefunden, erfüllt aber den Gruppenfilter nicht.');
          break;
        case 'invalid_password':
          add(STEP.user, false, 'Benutzer gefunden, aber Passwort falsch oder Konto gesperrt/abgelaufen.');
          break;
        case 'invalid_username':
          add(STEP.user, false, `Attribut „${config.usernameAttribute}“ fehlt beim Benutzer oder ist ungültig (max. 64 Zeichen).`);
          break;
      }
    } catch (err) {
      if (err instanceof LdapServiceBindError) add(STEP.user, false, err.message);
      else add(STEP.user, false, describeConnectionError(err, config));
    }
  }

  return finish();
}
