# Anmeldung über LDAP / Active Directory

Die Arbeitszeiterfassung kann Benutzer zusätzlich zur lokalen Anmeldung gegen einen
Verzeichnisdienst prüfen – wahlweise **LDAP** (z. B. OpenLDAP) und/oder **Active Directory (AD)**.
Beide Varianten werden getrennt konfiguriert (Admin-Bereich → *LDAP / Active Directory*).

## Inhalt

1. [Grundprinzip](#1-grundprinzip)
2. [Einstellungen im Überblick](#2-einstellungen-im-überblick)
3. [Einrichtung OpenLDAP](#3-einrichtung-openldap-schritt-für-schritt)
4. [Einrichtung Active Directory](#4-einrichtung-active-directory-schritt-für-schritt)
5. [Filter und Gruppen](#5-filter-und-gruppen)
6. [Zertifikate / CA](#6-zertifikate--ca)
7. [Verbindungstest](#7-verbindungstest)
8. [Fehlerbehebung](#8-fehlerbehebung)
9. [Sicherheitshinweise](#9-sicherheitshinweise)
10. [Rückfall auf lokale Anmeldung](#10-rückfall-auf-lokale-anmeldung)
11. [Test-Server mit Docker](#11-test-server-mit-docker-openldap)

---

## 1. Grundprinzip

Bei einer Anmeldung über LDAP/AD läuft Folgendes ab:

1. **Verschlüsselte Verbindung** zum Server – ausschließlich **LDAPS** (TLS ab dem ersten Byte,
   üblicherweise Port 636) oder **LDAP + StartTLS** (Port 389, TLS-Upgrade vor jeder Anmeldung).
   Eine unverschlüsselte Verbindung wird nie aufgebaut; scheitert StartTLS, wird abgebrochen.
2. **Service-Bind** mit einem technischen Konto (Bind DN + Passwort), das nur Leserechte braucht.
   Ohne Bind DN wird **anonym** gesucht – das funktioniert nur, wenn der Server anonyme Suche erlaubt
   (Active Directory erlaubt das standardmäßig nicht).
3. **Suche** nach dem Benutzer unterhalb des Base DN mit dem *Benutzerfilter*. Der Platzhalter
   `{{username}}` wird durch den eingegebenen Namen ersetzt – **maskiert nach RFC 4515**
   (`*`, `(`, `)`, `\`, NUL), Filter-Injection ist dadurch nicht möglich.
   Es muss **genau ein** Eintrag gefunden werden.
4. Optional: **Gruppenprüfung** (siehe [Abschnitt 5](#5-filter-und-gruppen)).
5. **Bind als Benutzer** mit dem eingegebenen Passwort – das ist die eigentliche Passwortprüfung.
   Leere Passwörter werden vorher immer abgelehnt (Schutz vor „unauthenticated bind“, das viele
   Server sonst als erfolgreiche anonyme Anmeldung werten).

Beim **ersten** erfolgreichen Login wird automatisch ein Benutzerkonto in der Anwendung angelegt –
**immer mit der Rolle `user`**, nie `admin` (auch dann nicht, wenn es der erste Benutzer überhaupt ist).
Administratorrechte vergibt ausschließlich ein bestehender Administrator in der Benutzerverwaltung.
Das Konto wird über eine stabile Verzeichnis-ID wiedererkannt (AD: `objectGUID`, OpenLDAP: `entryUUID`,
sonst der DN) – eine Umbenennung im Verzeichnis führt also nicht zu einem neuen Konto.

Übernommen werden: Benutzername (Attribut *Benutzername-Attribut*) und – falls vorhanden –
E-Mail-Adresse (Attribut *E-Mail-Attribut*). Passwörter werden nicht in der Anwendung gespeichert.

## 2. Einstellungen im Überblick

| Feld | Bedeutung | Beispiel LDAP | Beispiel AD |
|---|---|---|---|
| Aktiviert | Anmeldung über diesen Dienst erlauben | ✔ | ✔ |
| Host | Hostname oder IP **ohne** `ldap://`, Port oder Pfad. Muss zum Zertifikat passen. | `ldap.firma.local` | `dc01.firma.local` |
| Port | 1–65535 | `636` (LDAPS) / `389` (StartTLS) | `636` / `389` |
| Sicherheit | `LDAPS` oder `StartTLS` | LDAPS | LDAPS |
| Zertifikat prüfen | Nur für Tests abschalten! | ✔ | ✔ |
| CA-Zertifikat | PEM der ausstellenden CA (optional, falls nicht öffentlich vertrauenswürdig) | `-----BEGIN CERTIFICATE-----…` | Root-CA der Firmen-PKI |
| Base DN | Ab hier wird gesucht | `ou=people,dc=firma,dc=local` | `OU=Mitarbeiter,DC=firma,DC=local` |
| Bind DN | Technisches Lesekonto | `cn=readonly,dc=firma,dc=local` | `CN=svc-zeiterfassung,OU=Dienstkonten,DC=firma,DC=local` oder `svc-zeiterfassung@firma.local` oder `FIRMA\svc-zeiterfassung` |
| Bind-Passwort | Wird verschlüsselt gespeichert und nie wieder angezeigt. Leer lassen = unverändert. | | |
| Benutzerfilter | Muss `{{username}}` enthalten | `(&(objectClass=inetOrgPerson)(uid={{username}}))` | `(&(objectClass=user)(sAMAccountName={{username}}))` |
| Benutzername-Attribut | Name in der Anwendung (max. 64 Zeichen) | `uid` | `sAMAccountName` |
| E-Mail-Attribut | | `mail` | `mail` |
| Gruppenfilter | optional, siehe Abschnitt 5 | | `(memberOf=CN=Zeiterfassung,OU=Gruppen,DC=firma,DC=local)` |
| Timeout | 1000–30000 ms | `5000` | `5000` |

Ein deaktivierter Dienst darf unvollständig gespeichert werden (Entwurf). Zum Aktivieren sind
mindestens Host und Base DN nötig.

## 3. Einrichtung OpenLDAP (Schritt für Schritt)

1. **Lesekonto anlegen** (falls nicht vorhanden), z. B. `cn=readonly,dc=firma,dc=local`, mit Leserecht
   auf `ou=people` (und ggf. `ou=groups`). Beispiel-ACL in `olcAccess`:
   ```
   to dn.subtree="ou=people,dc=firma,dc=local" by dn.exact="cn=readonly,dc=firma,dc=local" read by * break
   ```
2. **TLS aktivieren** (`olcTLSCertificateFile`, `olcTLSCertificateKeyFile`, ggf. `olcTLSCACertificateFile`)
   und LDAPS (`ldaps:///` in `SLAPD_SERVICES`) bzw. StartTLS bereitstellen.
3. Im Admin-Bereich → *LDAP / Active Directory* → Karte **LDAP**:
   - Host `ldap.firma.local`, Port `636`, Sicherheit `LDAPS`
   - CA-Zertifikat einfügen, falls die CA nicht im System-Zertifikatsspeicher von Node.js liegt
   - Base DN `ou=people,dc=firma,dc=local`
   - Bind DN `cn=readonly,dc=firma,dc=local`, Bind-Passwort eintragen
   - Benutzerfilter `(&(objectClass=inetOrgPerson)(uid={{username}}))`
   - Benutzername-Attribut `uid`, E-Mail-Attribut `mail`
4. **Verbindung testen** (zuerst ohne, dann mit Testbenutzer) – siehe [Abschnitt 7](#7-verbindungstest).
5. **Aktiviert** einschalten und speichern. Auf der Anmeldeseite erscheint nun die Auswahl *LDAP*.

## 4. Einrichtung Active Directory (Schritt für Schritt)

1. **Dienstkonto anlegen**, z. B. `svc-zeiterfassung` in `OU=Dienstkonten`. Normale Domänenbenutzer
   dürfen das Verzeichnis lesen – zusätzliche Rechte sind nicht nötig. Passwort „läuft nie ab“
   setzen oder Ablauf überwachen (sonst fällt die Anmeldung aus).
2. **LDAPS auf den Domänencontrollern** sicherstellen: Jeder DC braucht ein Zertifikat mit
   *Server Authentication* und dem DC-FQDN im Subject/SAN (z. B. über AD CS – Vorlage
   „Domänencontroller-Authentifizierung“ / „Kerberos-Authentifizierung“). Prüfen mit `ldp.exe`
   (Verbindung → Port 636, SSL).
3. **Root-CA exportieren**: `certlm.msc` → Vertrauenswürdige Stammzertifizierungsstellen → Firmen-CA →
   Exportieren → *Base-64-codiert X.509 (.CER)*. Inhalt (PEM) in das Feld *CA-Zertifikat* kopieren.
4. Im Admin-Bereich → Karte **Active Directory**:
   - Host `dc01.firma.local` (FQDN wie im Zertifikat – **nicht** die IP-Adresse), Port `636`, LDAPS
   - Base DN `OU=Mitarbeiter,DC=firma,DC=local` (oder `DC=firma,DC=local` für die ganze Domäne)
   - Bind DN `svc-zeiterfassung@firma.local` (UPN), `FIRMA\svc-zeiterfassung` oder der volle DN
   - Benutzerfilter `(&(objectClass=user)(sAMAccountName={{username}}))`
   - Benutzername-Attribut `sAMAccountName`, E-Mail-Attribut `mail`
   - optional Gruppenfilter (Abschnitt 5)
5. Testen, aktivieren, speichern.

**Anmeldenamen bei AD:** Benutzer können sich mit `max`, `FIRMA\max` oder `max@firma.local` anmelden.
Domänenpräfix bzw. -suffix werden entfernt; `{{username}}` ist bei AD **immer der Kurzname**
(sAMAccountName). Gesucht wird ausschließlich unterhalb des konfigurierten Base DN. Weicht in Ihrer
Umgebung der UPN-Präfix vom sAMAccountName ab, melden sich Benutzer mit dem sAMAccountName an.

**Deaktivierte/gesperrte AD-Konten:** Der Bind als Benutzer schlägt fehl (AD meldet
`invalidCredentials`), die Anmeldung wird abgelehnt. Optional lassen sich deaktivierte Konten bereits
in der Suche ausschließen:
`(&(objectClass=user)(sAMAccountName={{username}})(!(userAccountControl:1.2.840.113556.1.4.803:=2)))`

## 5. Filter und Gruppen

### Benutzerfilter

Muss in Klammern stehen, balancierte Klammern haben und `{{username}}` enthalten. Beispiele:

| Zweck | Filter |
|---|---|
| OpenLDAP Standard | `(&(objectClass=inetOrgPerson)(uid={{username}}))` |
| OpenLDAP, Anmeldung mit uid **oder** E-Mail | `(&(objectClass=inetOrgPerson)(\|(uid={{username}})(mail={{username}})))` |
| AD Standard | `(&(objectClass=user)(sAMAccountName={{username}}))` |
| AD, nur aktive Konten | `(&(objectClass=user)(sAMAccountName={{username}})(!(userAccountControl:1.2.840.113556.1.4.803:=2)))` |
| AD, direkt mit Gruppe kombiniert | `(&(objectClass=user)(sAMAccountName={{username}})(memberOf=CN=Zeiterfassung,OU=Gruppen,DC=firma,DC=local))` |

> Liefert der Filter mehrere Einträge, wird die Anmeldung aus Sicherheitsgründen abgelehnt.

### Gruppenfilter (optional)

**Semantik:** Der Benutzer muss den Benutzerfilter **und** den Gruppenfilter erfüllen.
Ist der Gruppenfilter leer, darf sich jeder gefundene Benutzer anmelden. Ein Filter ohne äußere
Klammern (z. B. `memberOf=…`) wird automatisch eingeklammert.

Es gibt zwei Varianten:

**a) Filter auf den Benutzereintrag** (kein Platzhalter) – wird auf den gefundenen Benutzer angewendet,
entspricht `(&<Benutzerfilter><Gruppenfilter>)`. Typisch für AD und OpenLDAP mit `memberOf`-Overlay:

```
(memberOf=CN=Zeiterfassung,OU=Gruppen,DC=firma,DC=local)
```

Verschachtelte Gruppen in AD (Mitgliedschaft auch über Untergruppen, `LDAP_MATCHING_RULE_IN_CHAIN`):

```
(memberOf:1.2.840.113556.1.4.1941:=CN=Zeiterfassung,OU=Gruppen,DC=firma,DC=local)
```

Mehrere erlaubte Gruppen:

```
(|(memberOf=CN=Zeiterfassung,OU=Gruppen,DC=firma,DC=local)(memberOf=CN=Verwaltung,OU=Gruppen,DC=firma,DC=local))
```

**b) Suche nach einer Gruppe mit `{{dn}}`** – für OpenLDAP **ohne** memberOf-Overlay. `{{dn}}` wird durch
den (maskierten) DN des Benutzers ersetzt; ab Base DN muss mindestens eine passende Gruppe existieren.
Die Gruppen müssen dafür unterhalb des Base DN liegen (ggf. Base DN `dc=firma,dc=local` wählen).

```
(&(objectClass=groupOfNames)(cn=zeiterfassung)(member={{dn}}))
(&(objectClass=groupOfUniqueNames)(cn=zeiterfassung)(uniqueMember={{dn}}))
```

> Hinweis: Gruppenmitgliedschaften steuern nur, **ob** sich jemand anmelden darf. Sie vergeben
> **keine** Administratorrechte.

## 6. Zertifikate / CA

* Die Zertifikatsprüfung ist standardmäßig **aktiv** (Kette + Hostname). Der Host muss exakt dem
  Namen im Zertifikat (Subject CN oder SAN) entsprechen – bei IP-Adressen muss die IP im SAN stehen.
* Ist die ausstellende CA nicht öffentlich vertrauenswürdig (Firmen-PKI, selbstsigniert), das
  **CA-Zertifikat im PEM-Format** (`-----BEGIN CERTIFICATE----- …`) einfügen. Zwischenzertifikate
  können zusätzlich (untereinander) angehängt werden. Hinterlegte CAs **ersetzen** die
  Standard-Zertifizierungsstellen für diese Verbindung.
* Alternativ systemweit: Umgebungsvariable `NODE_EXTRA_CA_CERTS=/pfad/zur/firmen-ca.pem` für den
  Node.js-Prozess setzen.
* Zertifikat eines Servers anzeigen:
  ```
  openssl s_client -connect dc01.firma.local:636 -showcerts </dev/null
  openssl s_client -connect ldap.firma.local:389 -starttls ldap -showcerts </dev/null
  ```
* **„Zertifikat prüfen“ deaktivieren** ist nur für kurze Tests gedacht: die Verbindung bleibt zwar
  verschlüsselt, ist aber nicht gegen Man-in-the-Middle geschützt. Der Verbindungstest weist darauf hin.
* Mindestversion TLS 1.2.

## 7. Verbindungstest

Die Schaltfläche *Verbindung testen* prüft die (auch noch nicht gespeicherte) Konfiguration in Schritten
und bricht beim ersten Fehler ab:

| Schritt | Prüft |
|---|---|
| Konfiguration | Host, Base DN, Verschlüsselung, Platzhalter |
| Verbindung (TCP) | Erreichbarkeit von Host:Port (DNS, Firewall) |
| TLS / Zertifikat | TLS-Handshake bzw. StartTLS, Zertifikatskette, Hostname, Ablaufdatum |
| Service-Bind | Bind DN + Passwort (bzw. Hinweis auf anonyme Suche) |
| Suche Base DN | Base DN existiert und ist lesbar |
| Benutzer-Anmeldung | nur wenn Testbenutzer + Passwort angegeben: Suche, Gruppe, Passwort |

Wird eine ungespeicherte Konfiguration **ohne** Bind-Passwort getestet, verwendet der Test das
gespeicherte Passwort – aber **nur**, wenn Host, Port und Bind DN unverändert sind. Andernfalls muss
das Passwort erneut eingegeben werden (Schutz davor, das gespeicherte Passwort an einen fremden Server
zu senden). Testergebnisse werden im Audit-Log (`ldap.test`) ohne Passwörter protokolliert;
Konfigurationsänderungen als `ldap.update`.

## 8. Fehlerbehebung

| Meldung / Symptom | Ursache und Lösung |
|---|---|
| *Verbindung … abgelehnt* | Dienst läuft nicht oder falscher Port (LDAPS meist 636, StartTLS 389). |
| *Host … konnte nicht aufgelöst werden* | DNS-Name falsch oder vom Server nicht auflösbar. |
| *Zeitüberschreitung* | Firewall blockiert; Timeout ggf. erhöhen. |
| *Zertifikat ist selbstsigniert bzw. die CA ist nicht vertrauenswürdig* | CA-Zertifikat (PEM) hinterlegen. |
| *Der Hostname … passt nicht zum Zertifikat* | Exakt den Namen aus dem Zertifikat verwenden (FQDN statt IP/Kurzname). |
| *Das Serverzertifikat ist abgelaufen* | Zertifikat am Server erneuern. |
| *TLS-Aushandlung fehlgeschlagen – stimmen Port und Verschlüsselungsart?* | LDAPS auf Port 389 oder StartTLS auf 636 eingestellt. |
| *StartTLS … fehlgeschlagen* | Server unterstützt kein StartTLS → LDAPS verwenden. Es wird **nicht** unverschlüsselt weitergemacht. |
| *Service-Bind fehlgeschlagen: Bind DN oder Passwort falsch* | Zugangsdaten des Dienstkontos prüfen (AD: auch gesperrt/abgelaufen). |
| *Für den Bind DN ist kein Passwort hinterlegt* | Passwort eingeben (bei geändertem Host/Port/Bind DN im Test erforderlich). |
| *Base DN … existiert nicht* | Tippfehler oder fehlende Leserechte. |
| *Benutzer nicht gefunden* | Filter/Base DN/Attribut prüfen; AD: Kurzname verwenden. |
| *Der Benutzerfilter liefert mehrere Einträge* | Filter eindeutiger machen. |
| *Benutzer gefunden, erfüllt aber den Gruppenfilter nicht* | Gruppen-DN exakt prüfen; verschachtelte Gruppen → Regel `1.2.840.113556.1.4.1941`. |
| *Passwort falsch oder Konto gesperrt/abgelaufen* | Im Verzeichnis prüfen. |
| Login-Seite: „Verzeichnisdienst nicht erreichbar.“ | Technischer Fehler (Verbindung/TLS/Dienstkonto) – Verbindungstest ausführen, Server-Log (`module: ldap`) prüfen. |
| Login abgelehnt, obwohl Test ok | Es existiert bereits ein **lokales** Konto mit gleichem Namen – lokale Konten haben Vorrang. |

Server-Logs enthalten nie Passwörter; sie nennen nur Fehlercode und Kurzmeldung.

## 9. Sicherheitshinweise

* **Nur verschlüsselt:** LDAPS oder StartTLS; vor jedem Bind wird geprüft, dass die Verbindung
  über TLS läuft. Unverschlüsselte Konfigurationen werden bereits beim Speichern abgelehnt.
* **Zertifikatsprüfung aktiv lassen**; CA statt „nicht prüfen“ verwenden.
* **Dienstkonto mit minimalen Rechten** (nur lesen), starkes Passwort. Das Bind-Passwort wird mit dem
  Systemschlüssel (AES-256-GCM, abgeleitet vom `MASTER_KEY`) verschlüsselt in `ldap_settings`
  gespeichert, ist an den Dienst (`ldap`/`ad`) gebunden und wird über die API nie zurückgegeben.
* **Filter-Injection** ist ausgeschlossen: Benutzereingaben werden nach RFC 4515 maskiert.
* **Leere Passwörter** werden vor jedem Serverkontakt abgelehnt (kein anonymer Bind als „Login“).
* **Keine automatische Adminrolle:** Verzeichnisbenutzer werden immer als `user` angelegt.
  Die lokale Admin-Rolle ist davon unabhängig; Admins sollten **lokale** Konten behalten.
* **Kein Kontoübernahme durch LDAP:** Existiert ein lokales Konto mit demselben Benutzernamen,
  ist für diesen Namen nur die lokale Anmeldung möglich.
* Wird der Host einer gespeicherten Konfiguration geändert, ohne das Passwort neu einzugeben, bleibt
  das gespeicherte Bind-Passwort erhalten und wird künftig an den neuen Host gesendet. Bei Wechsel auf
  einen anderen Server daher das Passwort bewusst neu setzen (oder löschen).
* Login-Versuche unterliegen dem allgemeinen Rate-Limiting; Fehlversuche werden im Audit-Log
  festgehalten (ohne Passwort).

## 10. Rückfall auf lokale Anmeldung

* Die lokale Anmeldung bleibt **immer** verfügbar – LDAP/AD ist eine zusätzliche Option.
* Fällt der Verzeichnisdienst aus, können sich lokale Benutzer (insbesondere Administratoren)
  weiterhin anmelden. Mindestens **ein lokales Administratorkonto** sollte daher immer bestehen.
* LDAP/AD-Benutzer haben kein lokales Passwort und können sich während eines Ausfalls nicht anmelden.
* Zum Abschalten den Dienst im Admin-Bereich deaktivieren. Notfalls direkt in der Datenbank:
  ```sql
  UPDATE ldap_settings SET enabled = 0;   -- ggf. mit DB_TABLE_PREFIX, z. B. azb_ldap_settings
  ```

## 11. Test-Server mit Docker (OpenLDAP)

Zum Ausprobieren eignet sich das Image `osixia/openldap` (LDAPS und StartTLS). Die mitgelieferte CA des Images
ist seit Januar 2026 abgelaufen, daher zuerst eigene Test-Zertifikate erzeugen:

```bash
mkdir ldap-certs
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=Test-CA" -keyout ca.key -out ldap-certs/ca.crt
openssl req -newkey rsa:2048 -nodes -subj "/CN=ldap.firma.local" -keyout ldap-certs/ldap.key -out ldap.csr
echo "subjectAltName=DNS:ldap.firma.local" > san.ext
openssl x509 -req -in ldap.csr -CA ldap-certs/ca.crt -CAkey ca.key -CAcreateserial -days 365 -extfile san.ext -out ldap-certs/ldap.crt

docker create --name ldap-test \
  -p 1389:389 -p 1636:636 \
  -e LDAP_ORGANISATION="Firma" \
  -e LDAP_DOMAIN="firma.local" \
  -e LDAP_ADMIN_PASSWORD="admin-geheim" \
  -e LDAP_READONLY_USER=true \
  -e LDAP_READONLY_USER_USERNAME=readonly \
  -e LDAP_READONLY_USER_PASSWORD="readonly-geheim" \
  -e LDAP_TLS_VERIFY_CLIENT=never \
  --hostname ldap.firma.local \
  osixia/openldap:1.5.0
docker cp ldap-certs/. ldap-test:/container/service/slapd/assets/certs/
docker start ldap-test
```

Testbenutzer anlegen (`benutzer.ldif`):

```ldif
dn: ou=people,dc=firma,dc=local
objectClass: organizationalUnit
ou: people

dn: uid=max,ou=people,dc=firma,dc=local
objectClass: inetOrgPerson
uid: max
cn: Max Muster
sn: Muster
mail: max@firma.local
userPassword: max-geheim
```

```bash
docker cp benutzer.ldif ldap-test:/tmp/benutzer.ldif
docker exec ldap-test ldapadd -x -H ldap://localhost -D "cn=admin,dc=firma,dc=local" -w admin-geheim -f /tmp/benutzer.ldif
```

Einstellungen in der Anwendung:

| Feld | Wert |
|---|---|
| Host | `ldap.firma.local` (in der `hosts`-Datei auf `127.0.0.1` zeigen lassen – muss zum Zertifikat passen) |
| Port / Sicherheit | `1636` / LDAPS **oder** `1389` / StartTLS |
| CA-Zertifikat | Inhalt von `ldap-certs/ca.crt` |
| Base DN | `dc=firma,dc=local` |
| Bind DN | `cn=readonly,dc=firma,dc=local`, Passwort `readonly-geheim` |
| Benutzerfilter | `(&(objectClass=inetOrgPerson)(uid={{username}}))` |

Testbenutzer: `max` / `max-geheim`. Die Werte sind nur Beispiele für eine lokale Testumgebung.

### Automatische Tests

`npx vitest run tests/ldap.test.ts` (im Ordner `app`) startet einen In-Process-LDAP-Server (ldapjs)
mit einem zur Laufzeit per `openssl` erzeugten, selbstsignierten Zertifikat. Gesucht wird `openssl`
in `OPENSSL_BIN` und im `PATH`. Ohne `openssl` werden die
LDAPS-Tests übersprungen; die Tests zur Ablehnung unverschlüsselter Verbindungen laufen trotzdem.
Datenbanktests verwenden ausschließlich Tabellen mit dem Präfix `test_`.
