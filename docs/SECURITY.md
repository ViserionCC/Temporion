# Sicherheitskonzept

Dieses Dokument beschreibt, wie die Arbeitszeiterfassung Daten schützt, wo die Grenzen dieses Schutzes
liegen und was beim Betrieb zu beachten ist. Technische Details: `app/src/server/crypto/`, `app/src/server/security/`,
Vertrag in `docs/ARCHITECTURE.md` (Abschnitte 3–5).

---

## 1. Schlüsselhierarchie

```
 Umgebungsvariable (.env, nie in DB/Code/Logs)
 ┌──────────────────────────────────────────┐
 │ MASTER_KEY  (KEK, 256 bit, ID = MASTER_KEY_ID)          ┐
 │ MASTER_KEYS_PREVIOUS (nur während einer Rotation)        │
 └──────────────┬───────────────────────────┘              │
                │                                          │ HKDF-SHA256
                │ AES-256-GCM-Wrap                         ├── "azb-system-enc" ─▶ Systemschlüssel
                │ AAD = "dek:<userId>:<keyVersion>"        │       (E-Mail-Adressen, LDAP-Bind-Passwörter,
                ▼                                          │        Envelope "s1.<masterKeyId>.…")
 Tabelle encryption_keys                                   └── "azb-system-idx" ─▶ System-Blind-Index
 ┌──────────────────────────────────────────┐                      (email_hash)
 │ DEK pro Benutzer (256 bit, zufällig)      │
 │ wrapped_dek = "w1.<masterKeyId>.<iv>.<ct||tag>"
 │ key_version, status active|retired        │
 └──────────────┬───────────────────────────┘
                │ HKDF-SHA256
                ├── "azb-enc" ─▶ Datenschlüssel  ─▶ payload_enc = "v1.<keyVersion>.<iv>.<ct||tag>"
                │                                    AAD = "<tabelle>:<userId>:<datensatzId>"
                └── "azb-idx" ─▶ Indexschlüssel  ─▶ day_key = HMAC-SHA256(Indexschlüssel, "day" ‖ 0x00 ‖ Datum)
```

* **Algorithmus:** AES-256-GCM, 12-Byte-IV (für jede Verschlüsselung neu zufällig), 16-Byte-Authentifizierungs-Tag.
* **AAD (Associated Data)** bindet jedes Chiffrat an Tabelle, Benutzer und Datensatz. Wird ein Chiffrat in
  einen anderen Datensatz/zu einem anderen Benutzer kopiert oder auch nur ein Bit verändert, schlägt die
  Entschlüsselung fehl (`DecryptionError`, ohne Details zum Inhalt).
* **Cache:** Entschlüsselte (abgeleitete) Benutzerschlüssel werden max. 5 Minuten im Arbeitsspeicher gehalten
  (max. 1000 Einträge); beim Löschen eines Benutzers und bei Rotationen wird der Cache sofort geleert.
* **Crypto-Shredding:** Beim Löschen eines Benutzers werden seine DEKs gelöscht – eventuell noch vorhandene
  Chiffrate (z. B. in alten Backups) sind dann ohne diese Schlüssel nicht mehr entschlüsselbar
  (Ausnahme: Backups, die die Tabelle `encryption_keys` noch enthalten, siehe Abschnitt 4).

## 2. Was ist verschlüsselt – und was nicht?

| Verschlüsselt (AES-256-GCM) | Nicht verschlüsselt (Klartext in der DB) |
|---|---|
| Arbeitszeiten (Beginn/Ende, Pausen) | Benutzername (`username`, `username_lower`) |
| Datum eines Eintrags, Notizen, Pausenmodus | Rolle (admin/user), Anmeldequelle (local/ldap/ad), aktiv-Flag |
| Abwesenheiten (Art, Gutschrift, Notiz) | Zeitstempel `created_at`, `updated_at`, `last_login_at` |
| Benutzereinstellungen (Sollzeiten, Startsaldo, Name für Export, Farbe …) | **Anzahl** der Datensätze pro Benutzer (= Anzahl erfasster Tage/Intervalle) |
| E-Mail-Adresse (Systemschlüssel) | `day_key` (Blind-Index, siehe unten), `email_hash`, `external_id_hash` |
| LDAP/AD-Bind-Passwort (Systemschlüssel) | LDAP-Konfiguration ohne Passwort (Host, Base-DN …) |
| | Passwort-Hashes (Argon2id – nicht umkehrbar) |
| | Sessions (nur SHA-256 des Tokens), Audit-Log (ohne sensible Inhalte), IP-Adressen |

**Blind-Index `day_key`:** Ein HMAC über das Datum mit einem benutzerspezifischen Schlüssel. Er erlaubt,
„ein Eintrag pro Tag“ in der Datenbank zu erzwingen, ohne das Datum im Klartext zu speichern. Wer nur die
Datenbank hat, kann den Wert nicht auf ein Datum zurückführen. Er verrät jedoch, **ob zwei Datensätze
desselben Benutzers denselben Tag betreffen** und – zusammen mit `created_at`/`updated_at` – grob,
**wann** jemand Einträge angelegt hat. Ebenso sind gleiche E-Mail-Adressen am gleichen `email_hash` erkennbar.

## 3. Bedrohungsmodell

| Angreifer / Szenario | Schutz |
|---|---|
| Diebstahl eines **Datenbank-Dumps/Backups** (ohne `.env`) | Arbeitszeitdaten, E-Mails und Bind-Passwörter sind ohne Master Key nicht lesbar; Passwörter nur als Argon2id-Hash. |
| **Lesender SQL-Zugriff** (z. B. anderer DB-Benutzer, SQL-Injection in einer fremden App auf demselben Server) | wie oben. In dieser App verhindern parametrisierte Abfragen (knex) und `multipleStatements: false` SQL-Injection. |
| **Manipulation** einzelner Werte in der DB | GCM-Tag + AAD ⇒ Manipulation oder Vertauschen wird erkannt, die Daten werden nicht still verfälscht. |
| Angemeldeter Benutzer versucht, **fremde Daten** zu lesen (IDOR) | Alle Abfragen mit `WHERE user_id = req.user.id`; zusätzlich hätte er den falschen DEK. |
| **Administrator** der Anwendung | Hat keine API-Endpunkte, um Arbeitszeitdaten anderer zu lesen; sieht nur Benutzerliste, Rollen, Audit-Log, Systeminfo. |
| **CSRF**, Clickjacking, XSS, Brute-Force | Siehe Abschnitt 6. |
| **Kompromittierter Server** (Root/Prozess-Zugriff, `.env` gestohlen) | **Kein Schutz** – siehe Grenzen. |

## 4. Grenzen der Verschlüsselung (bitte lesen!)

* **Der Master Key liegt auf dem Server.** Die App muss Daten entschlüsseln können, also liegt der Schlüssel
  in der Umgebung (`.env`) des Servers. Wer den Server **und** die Umgebungsvariablen (oder den
  Arbeitsspeicher des Prozesses) kompromittiert, kann alle Daten entschlüsseln. Es handelt sich um
  *Verschlüsselung ruhender Daten* (Encryption at Rest), nicht um Ende-zu-Ende-Verschlüsselung.
* **Administratoren der App** haben keinen API-Zugriff auf fremde Arbeitszeiten. Ein **Betreiber mit
  Zugriff auf Master Key und Datenbank** (z. B. Server-Administrator) kann die Daten technisch aber
  entschlüsseln. Organisatorische Maßnahmen (wer hat Zugriff auf Server und `.env`?) bleiben nötig.
* **Backups:** Ein DB-Backup allein ist ohne Master Key wertlos – das ist gewollt. Daraus folgt:
  * Den Master Key **getrennt** von den DB-Backups und **sicher** aufbewahren (z. B. Passwort-Tresor,
    ausgedruckt im Safe). Niemals zusammen mit dem DB-Backup ablegen.
  * **Verlust des Master Keys = Verlust aller verschlüsselten Daten.** Es gibt keine Hintertür.
  * Nach einer Rotation den alten Key aufbewahren, solange es noch Backups gibt, die damit erstellt wurden.
* Metadaten (Abschnitt 2) sind nicht verschlüsselt.
* Daten im Browser (Anzeige, Excel-Export) und im Arbeitsspeicher des Servers liegen zwangsläufig im Klartext vor.

## 5. Master Key: Erzeugung und Rotation

### Ablage in Infisical (optional)
Mit `INFISICAL_*` lädt die App den Master Key beim Start aus Infisical (`app/src/server/infisical.ts`, Einrichtung: README).
Er liegt dann nicht mehr in der `.env`, wohl aber die Zugangsdaten der Machine Identity: Wer die `.env` lesen kann, kann
den Schlüssel weiterhin abrufen. Der Gewinn sind Zugriffsprotokoll, Widerruf und zentrale Rotation. Übernommen wird nur
eine feste Liste von Variablen, Weiterleitungen werden nicht befolgt, Werte erscheinen nicht im Log, und die Zugangsdaten
werden nach dem Laden aus der Prozessumgebung entfernt. Bei der Rotation (unten) die Werte in Infisical statt in `.env` ändern.

### Erzeugung (Erstinstallation)

1. `npm run genkey` ausführen – gibt 32 zufällige Bytes als Base64 (44 Zeichen) aus.
2. In `.env` eintragen: `MASTER_KEY=<Ausgabe>` und `MASTER_KEY_ID=k1`.
3. Den Key sofort zusätzlich sicher und getrennt sichern (siehe oben).
4. Die App prüft beim Start (`initCrypto()`), dass der Key gültiges Base64 mit genau 32 Byte ist, und bricht
   sonst mit einer klaren Meldung ab. Der Key wird nie geloggt.

### Rotation des Master Keys

Bei einer Rotation werden nur die **DEKs neu gewrappt** (und die wenigen Systemwerte neu verschlüsselt) –
die eigentlichen Arbeitszeitdaten müssen nicht angefasst werden.

1. Datenbank-Backup erstellen; alten Key bereithalten.
2. Neuen Key erzeugen: `npm run genkey`.
3. `.env` anpassen:
   ```
   MASTER_KEY=<neuer Key>
   MASTER_KEY_ID=k2
   MASTER_KEYS_PREVIOUS=k1:<alter Key>
   ```
   Ab jetzt wird mit `k2` verschlüsselt; mit `k1` gewrappte Daten bleiben über `MASTER_KEYS_PREVIOUS` lesbar.
4. Möglichst bei gestoppter App: `npm run rotate-master-key`.
   Das Script arbeitet in **einer Transaktion** und ist **idempotent** (erneutes Ausführen schadet nicht). Es
   * wrappt alle DEKs mit dem aktiven Key neu,
   * verschlüsselt E-Mail-Adressen und LDAP-Bind-Passwörter neu,
   * berechnet `email_hash` neu (der System-Blind-Index hängt am aktiven Master Key),
   * gibt die Anzahlen aus, u. a. „Verbleibend unter altem Key“.
5. Steht dort `0`: `MASTER_KEYS_PREVIOUS` leeren, App neu starten. Alten Key archivieren (für alte Backups).
6. Die Systeminfo im Admin-Bereich zeigt aktiven Key, frühere Keys und `keysOnOldMaster`.

> Hinweis: `external_id_hash` (LDAP/AD) kann nicht neu berechnet werden, da die Kennung nicht im Klartext
> vorliegt. Lookups sollten während/nach einer Rotation `systemBlindIndexAll()` (aktueller + frühere Keys)
> verwenden bzw. den Wert beim nächsten erfolgreichen LDAP-Login aktualisieren.

### Rotation des Benutzer-DEK (vorbereitet)

`rotateUserDek(userId)` erzeugt einen neuen DEK mit `key_version + 1`, setzt den alten auf `retired`
(bleibt zum Lesen erhalten) und ruft in derselben Transaktion den registrierten Hook
`reencryptAllForUser(trx, userId, { oldVersion, newVersion })` auf (`registerReencryptHook`). Dieser Service
liest alle Datensätze des Benutzers, verschlüsselt sie mit der neuen Version und berechnet `day_key` neu.
Schlägt der Hook fehl, wird alles zurückgerollt. Ohne registrierten Hook wird die DEK-Rotation abgelehnt.

## 6. Weitere Schutzmaßnahmen

**Passwörter:** Argon2id (`@node-rs/argon2`) mit den OWASP-Parametern m = 19 MiB, t = 2, p = 1, zufälligem
Salt. Richtlinie: 10–256 Zeichen, nicht gleich Benutzername/E-Mail, keine trivialen Passwörter
(kleine Sperrliste, z. B. „Passwort123“). Ungültige Hashes führen zu „falsches Passwort“, nicht zu Fehlern.
Lange Passphrasen sind ausdrücklich erwünscht; Sonderzeichen-Zwang gibt es bewusst nicht (NIST SP 800-63B).

**Sessions:** Serverseitig, Cookie `azb_sid` mit 32 zufälligen Bytes, in der DB nur `sha256(token)`.
`HttpOnly`, `SameSite=Strict`, `Secure` (Produktion bzw. `COOKIE_SECURE=true`), gleitender Ablauf
(`SESSION_TTL_HOURS`), max. 7 Tage absolut. Logout löscht die Session; Passwortänderung beendet alle anderen
Sessions; deaktivierte Benutzer verlieren sofort alle Sessions.

**CSRF:** Double-Submit-Token: `GET /api/auth/csrf` setzt Cookie `azb_csrf` (lesbar für das Frontend,
`SameSite=Strict`); jede POST/PUT/PATCH/DELETE-Anfrage muss das Token im Header `X-CSRF-Token` senden
(konstantzeitiger Vergleich). Zusätzlich muss `Origin` bzw. `Referer` – falls vorhanden – `APP_ORIGIN` oder
der eigenen Host-Origin entsprechen. Gilt auch für Login und Registrierung. Fehler: 403 `CSRF_INVALID`.

**XSS / Security-Header (helmet):** Content-Security-Policy `default-src 'self'; script-src 'self'`
(keine Inline-Skripte, kein `eval`), `style-src 'self' 'unsafe-inline'` (nötig, weil Recharts und Radix UI
Inline-Styles für Diagramme und Popover-Positionen setzen; erlaubt keine Skriptausführung),
`img-src 'self' data:`, `connect-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`,
`form-action 'self'`; `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
HSTS nur in Produktion. React escaped alle Ausgaben; `dangerouslySetInnerHTML` wird nicht verwendet.

**SQL-Injection:** Ausschließlich parametrisierte Abfragen über Drizzle ORM (mysql2), keine String-Verkettung von Eingaben,
`multipleStatements: false`. Eingaben werden mit zod validiert.

**Rate Limiting:** Login 10 Fehlversuche / 15 min je IP + Benutzername und 50 Fehlversuche / 15 min je IP;
Registrierung 5 / Stunde je IP; gesamte API 600 / 15 min je angemeldetem Benutzer, ohne Anmeldung 600 / 15 min je IP
(so sperren sich Benutzer hinter derselben Firmen-IP nicht gegenseitig aus). Antwort 429 `RATE_LIMITED`.

**LDAP/AD:** nur `ldaps://` oder StartTLS, Zertifikatsprüfung standardmäßig aktiv, Benutzereingaben im
Filter werden nach RFC 4515 escaped, Bind-Passwort verschlüsselt gespeichert und nie an das Frontend geliefert.

**Audit-Logging:** Sicherheitsrelevante Ereignisse (Login erfolgreich/fehlgeschlagen, Logout,
Registrierung, Passwortänderung, Rollen-/Statusänderungen, Löschen von Benutzern, Änderungen an
System- und LDAP-Einstellungen, Export/Import) werden mit Zeitpunkt, handelndem Benutzer, Ziel und IP
protokolliert – **ohne** Passwörter, Tokens oder Arbeitszeitinhalte. Anwendungslogs (pino) schwärzen
`password`, `passwordConfirm`, `currentPassword`, `newPassword`, `bindPassword`, `Cookie`, `Authorization`,
`X-CSRF-Token` und `Set-Cookie`.

**Fehlermeldungen:** Keine Stacktraces oder SQL-Details an den Client; Entschlüsselungsfehler ohne Inhalt.

## 7. Empfehlungen für den Betrieb

* **HTTPS über Reverse Proxy** (nginx, Apache, Caddy) mit gültigem Zertifikat; die App selbst nur
  auf `localhost` bzw. im internen Netz lauschen lassen.
* `NODE_ENV=production`, `COOKIE_SECURE=auto` (oder `true`), `APP_ORIGIN=https://<ihre-domain>`.
* `TRUST_PROXY=true` **nur** hinter einem Reverse Proxy setzen – sonst können Clients ihre IP über
  `X-Forwarded-For` fälschen (Rate Limiting, Audit-Log).
* `.env` mit restriktiven Dateirechten (nur der Dienstbenutzer darf lesen), nie einchecken, nie in Tickets/Chats kopieren.
* Eigener DB-Benutzer nur mit Rechten auf die App-Datenbank; DB nicht öffentlich erreichbar.
* Regelmäßige DB-Backups **und** separate, sichere Aufbewahrung des Master Keys; Wiederherstellung testen.
* Abhängigkeiten aktuell halten (`npm audit`), Server-Updates einspielen.
* Audit-Log regelmäßig auf auffällige fehlgeschlagene Logins prüfen.
* Nach der Ersteinrichtung bleibt die Registrierung standardmäßig deaktiviert – nur bei Bedarf öffnen.

## Schlüsselsicherung (Einstellungen → Schlüssel)

Jeder Benutzer kann seine Datenschlüssel (DEKs) als `.azbkey`-Datei herunterladen und später wieder einspielen.

- Verfahren: Passphrase → scrypt (N=2^17, r=8, p=1, 128 MiB) → AES-256-GCM. Es werden ausschließlich symmetrische Verfahren
  verwendet (kein RSA/ECC). Nach heutigem Stand gelten sie auch gegenüber Quantencomputern als sicher (Grover halbiert die
  Schlüsselstärke von AES-256 auf etwa 128 Bit); die Sicherheit hängt an der Länge der Passphrase (mindestens 12 Zeichen).
- Die Datei ist über die Benutzer-ID authentifiziert (AAD) und nur für das eigene Konto einspielbar.
- Download und Wiederherstellung verlangen das Anmeldepasswort (lokale Konten), sind rate-limitiert und werden im Audit-Log
  ohne Inhalte protokolliert.
- Wiederherstellung überschreibt nie einen vorhandenen, entschlüsselbaren Schlüssel mit abweichendem Inhalt (409). Nicht mehr
  entschlüsselbare Schlüssel (z. B. nach Verlust des Master Keys) werden unter dem aktuellen Master Key neu gewrappt.
- Der Master Key des Servers wird nicht über die Oberfläche ausgegeben; er bleibt in `.env` und muss getrennt gesichert werden.

## Excel-Vorlagen der Organisation

Vorlagen werden ausschließlich von Administratoren hochgeladen, zugeordnet und gelöscht (`/api/admin/templates`). Benutzer sehen
nur die Namen fertig zugeordneter Vorlagen (`GET /api/templates`) und wählen sie im Export; Datei und Zuordnung erhalten sie nie.
Die Vorlagen enthalten keine Benutzerdaten und sind deshalb mit dem Systemschlüssel verschlüsselt (Tabelle `org_templates`,
AAD `org_templates:<id>:payload|file`). Die frühere benutzerbezogene Tabelle `export_templates` wird nicht mehr verwendet.
Hochgeladene Dateien gelten als nicht vertrauenswürdig: nur `.xlsx`, höchstens 5 MB, Zip-Größe und -Anzahl begrenzt, keine
Makros (`vbaProject`), keine externen Verknüpfungen; alle eingetragenen Texte werden als reiner Text geschrieben (keine
Formel-Injektion).

## Erscheinungsbild (Administration)

Standard-Akzentfarbe und Logo sind öffentlich lesbar (Anmeldeseite). Logos: nur PNG/JPEG/WebP (Prüfung per Magic Bytes, kein SVG),
höchstens 512 KB, Auslieferung mit `nosniff` und restriktiver CSP.

## Unternehmen und Rollen

| Rolle | Rechte |
|---|---|
| `admin` | gesamte Administration, alle Vorlagen und Unternehmen; keine fremden Arbeitszeitdaten |
| `org_admin` | nur Vorlagen des eigenen Unternehmens (`/api/admin/templates`), alles andere unter `/api/admin` liefert 403 |
| `user` | eigene Daten; im Export gemeinsame Vorlagen und die des eigenen Unternehmens |

* Jeder Vorlagenzugriff verlangt einen Scope (`manageScope`/`exportScope` in `services/templates.ts`). Fremde Vorlagen
  liefern 404, auch beim Export mit bekannter ID.
* Organisationsadmins können kein Unternehmen wählen; es kommt immer aus ihrer Sitzung. Die Rolle setzt ein Unternehmen
  voraus und muss vor einem Wechsel entzogen werden.
* Gemeinsam für alle Unternehmen gelten LDAP/AD, Erscheinungsbild, Funktionen, Registrierung und Audit-Log.
* Neue und per LDAP angelegte Benutzer haben kein Unternehmen, bis ein Systemadministrator sie zuordnet.
