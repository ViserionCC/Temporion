/**
 * Sichere LDAP-Verbindung auf Basis von `ldapts`.
 *
 * Regeln:
 *  - Nur `ldaps://` (TLS ab dem ersten Byte) oder `ldap://` + StartTLS.
 *  - Bei StartTLS wird die TLS-Aushandlung VOR jedem Bind/jeder Suche erzwungen;
 *    schlägt sie fehl, wird die Verbindung abgebrochen (kein Fallback auf Klartext).
 *  - Vor jedem Bind wird geprüft, dass der aktuelle Socket ein verschlüsselter TLS-Socket ist.
 *  - Zertifikatsprüfung über `rejectUnauthorized`, optionale eigene CA, SNI/Hostname = konfigurierter Host.
 */
import net, { isIP } from 'node:net';
import tls from 'node:tls';
import { Client, type SearchOptions, type SearchResult } from 'ldapts';
import type { LdapConfig } from '@azb/shared';

/** Verbindungs-/TLS-Fehler (Netzwerk, Zertifikat, Timeout, StartTLS nicht möglich). */
export class LdapConnectionError extends Error {
  constructor(
    message: string,
    public readonly reason: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'LdapConnectionError';
  }
}

export type LdapConnConfig = Pick<LdapConfig, 'host' | 'port' | 'security' | 'rejectUnauthorized' | 'caCert' | 'timeoutMs'>;

export function buildTlsOptions(cfg: LdapConnConfig): tls.ConnectionOptions {
  const opts: tls.ConnectionOptions = {
    rejectUnauthorized: cfg.rejectUnauthorized !== false,
    minVersion: 'TLSv1.2',
  };
  if (cfg.caCert && cfg.caCert.trim()) opts.ca = [cfg.caCert.trim()];
  // SNI darf keine IP-Adresse sein; die Hostnamenprüfung erfolgt trotzdem gegen `host`.
  if (isIP(cfg.host) === 0) opts.servername = cfg.host;
  return opts;
}

export function buildUrl(cfg: LdapConnConfig): string {
  const host = isIP(cfg.host) === 6 ? `[${cfg.host}]` : cfg.host;
  const scheme = cfg.security === 'ldaps' ? 'ldaps' : 'ldap';
  return `${scheme}://${host}:${cfg.port}`;
}

/** Netzwerk-/TLS-Fehler (im Gegensatz zu LDAP-Ergebniscodes)? */
export function isConnectionFailure(err: unknown): boolean {
  if (err instanceof LdapConnectionError) return true;
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; name?: string; message?: string };
  if (typeof e.code === 'string') return true; // ECONNREFUSED, ETIMEDOUT, CERT_*, ERR_TLS_* …
  if (e.name === 'ResultCodeError' || typeof e.code === 'number') return false;
  return /timeout|timed out|socket|connect|closed|ECONN|EHOST|ENOTFOUND|TLS|certificate/i.test(e.message ?? '');
}

/** Verständliche deutsche Meldung für Verbindungsfehler (ohne sensible Daten). */
export function describeConnectionError(err: unknown, cfg: LdapConnConfig): string {
  const e = (err ?? {}) as { code?: unknown; message?: string; reason?: string; cause?: unknown };
  const inner = (e.cause ?? {}) as { code?: unknown; message?: string };
  const code = String((typeof e.code === 'string' ? e.code : undefined) ?? inner.code ?? '');
  const msg = `${e.message ?? ''} ${inner.message ?? ''}`;
  const target = `${cfg.host}:${cfg.port}`;
  if (err instanceof LdapConnectionError && err.reason === 'starttls') {
    return `StartTLS auf ${target} fehlgeschlagen – der Server unterstützt StartTLS nicht oder das Zertifikat ist ungültig. Es wird keine unverschlüsselte Verbindung aufgebaut.`;
  }
  switch (code) {
    case 'ECONNREFUSED':
      return `Verbindung zu ${target} abgelehnt – läuft der Dienst und ist der Port richtig?`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Host „${cfg.host}“ konnte nicht aufgelöst werden (DNS).`;
    case 'ETIMEDOUT':
    case 'ESOCKETTIMEDOUT':
      return `Zeitüberschreitung beim Verbinden mit ${target} (Firewall?).`;
    case 'ECONNRESET':
      return `Verbindung zu ${target} wurde vom Server getrennt – evtl. falscher Port oder falsche Verschlüsselungsart (LDAPS/StartTLS).`;
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return `Host ${cfg.host} ist nicht erreichbar.`;
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
      return 'Zertifikat ist selbstsigniert bzw. die CA ist nicht vertrauenswürdig – CA-Zertifikat (PEM) hinterlegen.';
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'UNABLE_TO_GET_ISSUER_CERT':
    case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
      return 'Zertifikatskette kann nicht geprüft werden – CA-/Zwischenzertifikat (PEM) hinterlegen.';
    case 'CERT_HAS_EXPIRED':
      return 'Das Serverzertifikat ist abgelaufen.';
    case 'CERT_NOT_YET_VALID':
      return 'Das Serverzertifikat ist noch nicht gültig (Systemzeit prüfen).';
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
      return `Der Hostname „${cfg.host}“ passt nicht zum Zertifikat (Subject/SAN) – exakt den Namen aus dem Zertifikat verwenden.`;
    case 'EPROTO':
    case 'ERR_SSL_WRONG_VERSION_NUMBER':
      return `TLS-Aushandlung mit ${target} fehlgeschlagen – spricht der Port ${cfg.security === 'ldaps' ? 'LDAPS (meist 636)' : 'LDAP mit StartTLS (meist 389)'}?`;
    default:
      if (/timeout|timed out/i.test(msg)) return `Zeitüberschreitung bei der Kommunikation mit ${target}.`;
      if (/wrong version number|ssl|tls/i.test(msg)) {
        return `TLS-Aushandlung mit ${target} fehlgeschlagen – stimmen Port und Verschlüsselungsart?`;
      }
      return `Verbindung zu ${target} fehlgeschlagen.`;
  }
}

/**
 * Eine LDAP-Sitzung, die garantiert verschlüsselt ist. Immer mit `close()` beenden.
 */
export class SecureLdapConnection {
  private readonly client: Client;
  private tlsSocket: tls.TLSSocket | null = null;
  private tlsReady = false;

  private constructor(private readonly cfg: LdapConnConfig) {
    const tlsOptions = buildTlsOptions(cfg);
    // Jede TLS-Verbindung (ldaps:// oder StartTLS-Upgrade) läuft über diese Funktion –
    // so kennen wir den TLS-Socket und können vor jedem Bind prüfen, dass er aktiv ist.
    const createSecureConnection = ((...args: Parameters<typeof tls.connect>) => {
      const sock = (tls.connect as (...a: unknown[]) => tls.TLSSocket)(...args);
      this.tlsSocket = sock;
      sock.once('secureConnect', () => {
        this.tlsReady = true;
      });
      sock.once('close', () => {
        this.tlsReady = false;
      });
      return sock;
    }) as typeof tls.connect;

    // Bei StartTLS beginnt die Verbindung unverschlüsselt. ldapts würde sie nach einem Abbruch von selbst neu
    // aufbauen – ohne StartTLS, und das nächste Bind ginge im Klartext hinaus. Daher ist nur eine Verbindung erlaubt.
    let opened = false;
    const createConnection = ((...args: [number, string]) => {
      if (opened) throw new LdapConnectionError('Verbindung getrennt – kein erneuter Aufbau ohne Verschlüsselung.', 'insecure');
      opened = true;
      return net.connect(...args);
    }) as typeof net.connect;

    this.client = new Client({
      url: buildUrl(cfg),
      timeout: cfg.timeoutMs,
      connectTimeout: cfg.timeoutMs,
      // Nur für ldaps://: Mit tlsOptions spricht ldapts auch bei ldap:// sofort TLS, StartTLS schlägt dann immer fehl.
      ...(cfg.security === 'ldaps' ? { tlsOptions } : {}),
      strictDN: false,
      createConnection,
      createSecureConnection,
    });
  }

  /**
   * Baut die Verbindung auf. Bei StartTLS wird sofort das Upgrade durchgeführt; schlägt es fehl,
   * wird die Verbindung geschlossen und ein LdapConnectionError geworfen.
   */
  static async open(cfg: LdapConnConfig): Promise<SecureLdapConnection> {
    if (cfg.security !== 'ldaps' && cfg.security !== 'starttls') {
      throw new LdapConnectionError('Unverschlüsselte LDAP-Verbindungen sind nicht erlaubt.', 'insecure');
    }
    const conn = new SecureLdapConnection(cfg);
    if (cfg.security === 'starttls') {
      try {
        await conn.client.startTLS(buildTlsOptions(cfg));
      } catch (err) {
        await conn.close();
        // Netzwerk-/Zertifikatsfehler (ECONNREFUSED, CERT_* …) unverändert weitergeben,
        // alles andere (z. B. Server lehnt StartTLS ab) als StartTLS-Fehler melden.
        if (typeof (err as { code?: unknown })?.code === 'string') throw err;
        throw new LdapConnectionError('StartTLS fehlgeschlagen.', 'starttls', err);
      }
      conn.assertEncrypted();
    }
    return conn;
  }

  /** Aktueller TLS-Socket (für Zertifikatsinformationen im Verbindungstest). */
  get socket(): tls.TLSSocket | null {
    return this.tlsSocket;
  }

  private assertEncrypted(): void {
    const s = this.tlsSocket;
    if (!s || !this.tlsReady || !s.encrypted || s.destroyed) {
      throw new LdapConnectionError('Verbindung ist nicht verschlüsselt – Bind abgebrochen.', 'insecure');
    }
  }

  /**
   * Simple Bind. Bei ldaps wird die Verbindung beim ersten Vorgang aufgebaut (immer TLS),
   * bei StartTLS ist sie bereits verschlüsselt – das wird vor dem Bind erneut geprüft.
   */
  async bind(dn: string, password: string): Promise<void> {
    if (!password) {
      // Simple Bind mit leerem Passwort = "unauthenticated bind" → wäre faktisch anonym.
      throw new Error('Leeres Passwort beim Bind ist nicht erlaubt.');
    }
    if (this.cfg.security === 'starttls') this.assertEncrypted();
    await this.client.bind(dn, password);
    this.assertEncrypted();
  }

  async search(baseDn: string, options: SearchOptions): Promise<SearchResult> {
    if (this.cfg.security === 'starttls') this.assertEncrypted();
    const res = await this.client.search(baseDn, options);
    this.assertEncrypted();
    return res;
  }

  /** Trennt die Verbindung (Fehler beim Trennen werden ignoriert). */
  async close(): Promise<void> {
    if (this.client.isConnected) {
      let timer: NodeJS.Timeout | undefined;
      try {
        // Unbind höflich versuchen, aber nicht auf einen hängenden Server warten.
        await Promise.race([
          this.client.unbind(),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 1000);
          }),
        ]);
      } catch {
        /* ignorieren */
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    try {
      this.tlsSocket?.destroy();
    } catch {
      /* ignorieren */
    }
  }
}
