<div align="center">

# Temporion

**Persönliche Arbeitszeiterfassung – verschlüsselt, mehrbenutzerfähig, mit Excel-Export in Ihre Originalvorlage.**

Selbst gehostet · Pro Benutzer verschlüsselt (AES-256-GCM) · LDAP / Active Directory · Hell/Dunkel · Docker-ready

[Schnellstart](#schnellstart-mit-docker) · [Funktionen](#funktionen) · [Konfiguration](#konfiguration) · [Sicherheit](#sicherheit) · [Dokumentation](#dokumentation)

</div>

---

## Funktionen

**Erfassen & Auswerten**
- Arbeitsbeginn und -ende, Pausen (als Zeitraum oder Dauer), mehrere Intervalle pro Tag, Arbeit über Mitternacht
- Abwesenheiten: Urlaub, Krankenstand, Arztbesuch (fehlende Zeit wird gutgeschrieben), Feiertag, Zeitausgleich, Sonstiges
- Live-Berechnung von Anwesenheit, Pause, Netto-, Soll- und Differenzzeit sowie Überstunden/Minusstunden
- Individuelle Sollarbeitszeit pro Wochentag, österreichische Feiertage, Urlaubsjahr ab Eintrittsdatum, automatische Urlaubstage (z. B. 24.12./31.12.)
- Dashboard mit Tages-, Wochen-, Monats- und Jahreswerten, Überstundenkonto und dezenten Diagrammen
- Kalender- und Monatsübersicht, Erkennung fehlender Einträge
- Zeitausgleich und Überstunden lassen sich organisationsweit abschalten (Benutzer können sie unter *Einstellungen → Erweitert* wieder aktivieren)

**Excel**
- Export in die **Originalvorlage** (Layout, Formatierung, Druckbereich und Beschriftungen bleiben erhalten; die Vorlage wird nie überschrieben)
- Einzelner Monat, ganzes Jahr, freier Zeitraum oder gesamte Aufzeichnung
- **Eigene Excel-Vorlagen** (Administration → Vorlagen): hochladen und per Zellvorschau festlegen, welches Feld wohin geschrieben wird. Benutzer wählen sie nur im Export, ändern können sie nur Administratoren
- **Mehrere Unternehmen** (Administration → Unternehmen): Benutzer zuordnen und Organisationsadmins ernennen, die nur die Vorlagen ihres eigenen Unternehmens verwalten. Vorlagen des Systemadministrators gelten wahlweise für alle oder für ein Unternehmen
- Import bisheriger Excel-Aufzeichnungen mit Vorschau

**Benutzer & Sicherheit**
- Einrichtungsassistent bei der ersten Anmeldung (Name, Urlaub, Sollzeiten, kurze Einführung)
- Der erste registrierte Benutzer wird atomar Administrator, danach ist die Registrierung abschaltbar
- Rollen Administrator/Benutzer, Audit-Log für administrative Aktionen
- Optional LDAP / Active Directory (nur LDAPS oder StartTLS), lokale Anmeldung bleibt immer verfügbar
- Schlüsselsicherung: eigenen Datenschlüssel passwortgeschützt herunterladen und wiederherstellen

**Anpassbar**
- Administrator stellt **Name, Logo (zugleich Favicon) und Akzentfarbe** für die ganze Installation ein
- Hell, Dunkel oder System; responsive für Desktop, Tablet und Smartphone
- Deutsche Oberfläche, Zeitzone Europe/Vienna, Datum `TT.MM.JJJJ`, 24-Stunden-Zeit

## Technik

| Bereich | Technik |
|---|---|
| Framework | [TanStack Start](https://tanstack.com/start) (TanStack Router, Vite, Nitro), React 19, TypeScript |
| Oberfläche | Tailwind CSS v4, Radix UI, Recharts, TanStack Query |
| API | REST unter `/api` mit [Hono](https://hono.dev), Argon2id, ldapts |
| Datenzugriff | [Drizzle ORM](https://orm.drizzle.team) (mysql2) mit versionierten SQL-Migrationen |
| Datenbank | MySQL ≥ 8 / MariaDB ≥ 10.4 |
| Excel | Python 3 + openpyxl (befüllt die Originalvorlage) |
| Gemeinsam | `@azb/shared`: Datenmodelle und Berechnungslogik für Server und Oberfläche |

---

## Schnellstart mit Docker

Voraussetzung: Docker mit Compose. Sie brauchen **nicht** den Quellcode, nur zwei Dateien. Das fertige Image (Oberfläche, API und Excel-Export) kommt aus der GitHub Container Registry, die `docker-compose.yml` startet zusätzlich eine MariaDB.

```bash
mkdir temporion && cd temporion
curl -fsSLO https://raw.githubusercontent.com/ViserionCC/Temporion/main/docker-compose.yml
curl -fsSL  https://raw.githubusercontent.com/ViserionCC/Temporion/main/.env.docker.example -o .env
```

In `.env` mindestens setzen:

```ini
APP_ORIGIN=http://localhost:3001      # exakt die Adresse, die Sie im Browser verwenden
DB_PASSWORD=<zufälliges Passwort>
DB_ROOT_PASSWORD=<zufälliges Passwort>
MASTER_KEY=<openssl rand -base64 32>
```

```bash
docker compose up -d
```

Danach <http://localhost:3001> öffnen und den ersten Benutzer registrieren, er wird Administrator.

> **Wichtig:** Sichern Sie den `MASTER_KEY` getrennt vom Datenbank-Backup. Ohne ihn sind die verschlüsselten Daten nicht wiederherstellbar.

Ist das Paket privat, vorher `docker login ghcr.io` mit einem Token mit der Berechtigung `read:packages`. Update auf die neueste Version: `docker compose pull && docker compose up -d`. Eine bestimmte Version legen Sie mit `TEMPORION_IMAGE=ghcr.io/viserioncc/temporion:1.0.0` in der `.env` fest.

**Selbst bauen** (Quellcode geklont): `docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`

**Betrieb hinter HTTPS** (empfohlen, Pflicht für den Produktivbetrieb): Reverse Proxy (Caddy, nginx, Traefik) vor die App stellen und in `.env` setzen: `APP_ORIGIN=https://zeit.example.com`, `COOKIE_SECURE=true`, `TRUST_PROXY=true`. `COOKIE_SECURE=false` ist nur für Tests über `http://` gedacht.

**Eigene, bereits vorhandene Datenbank verwenden:** In `docker-compose.yml` den Dienst `db` entfernen und für `app` die Variablen `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` auf Ihre Datenbank richten. Die App legt nur ihre eigenen Tabellen an und verändert keine fremden.

Nützliche Befehle:

```bash
docker compose logs -f app        # Logs
docker compose ps                 # Status inkl. Healthcheck
docker compose down               # stoppen (Daten bleiben im Volume db-data)
```

Das Container-Dateisystem ist schreibgeschützt, der Prozess läuft als Nicht-Root-Benutzer ohne zusätzliche Rechte. Die Datenbank veröffentlicht keinen Port.

---

## Installation ohne Docker

**Voraussetzungen:** Node.js ≥ 22.9, Python ≥ 3.10, MySQL/MariaDB.

```bash
npm install
python3 -m pip install -r excel/requirements.txt
cp .env.example .env
npm run genkey                     # Ausgabe als MASTER_KEY in .env eintragen
```

`.env` anpassen (Datenbankzugang, `MASTER_KEY`). Für `npm start` setzen Sie `APP_ORIGIN=http://localhost:3001` (für `npm run dev` bleibt es `http://localhost:5173`); der CSRF-Schutz lehnt Anmeldungen von einer anderen Adresse ab. Die Datei enthält Zugangsdaten und Schlüssel, ist in `.gitignore` eingetragen und darf **nie** eingecheckt werden.

```bash
npm run dev                        # Entwicklung (Hot Reload): Oberfläche + API auf http://localhost:5173
# oder Produktion (ein Prozess):
npm run build
npm start                          # http://localhost:3001
```

Die Migrationen laufen beim Start automatisch (manuell: `npm run migrate`). Bestehende fremde Tabellen in der Datenbank werden weder gelöscht noch verändert. Optional setzt `DB_TABLE_PREFIX` ein Präfix für alle Tabellen.

---

## Erster Administrator

1. Anwendung öffnen und **Registrieren** wählen.
2. Benutzername, E-Mail und Passwort (mindestens 10 Zeichen) eingeben.
3. Der **allererste** Benutzer wird automatisch **Administrator**. Das ist atomar abgesichert, auch bei gleichzeitigen Registrierungen gibt es genau einen ersten Admin.
4. Danach ist die öffentliche Registrierung deaktiviert (wieder einschaltbar unter *Administration → System*). Weitere Benutzer erhalten die Rolle *Benutzer*.

Anschließend unter *Einstellungen → Arbeitszeit* Sollzeiten, Urlaubsanspruch, Eintrittsdatum und den Namen für den Export eintragen. Bisherige Excel-Aufzeichnungen lassen sich unter *Export & Import → Import* übernehmen.

## Konfiguration

Alle Einstellungen kommen aus Umgebungsvariablen. Es gibt keine Zugangsdaten im Quellcode.

| Variable | Bedeutung | Standard |
|---|---|---|
| `APP_ORIGIN` | Öffentliche Adresse der App (Origin-/CSRF-Prüfung) | `http://localhost:5173` |
| `PORT` | Port der App | `3001` |
| `TRUST_PROXY` | `true` hinter einem Reverse Proxy | `false` |
| `COOKIE_SECURE` | `auto` (bei Produktion an), `true`, `false` | `auto` |
| `SESSION_TTL_HOURS` | Gültigkeit der Sitzung | `12` |
| `DB_HOST` · `DB_PORT` · `DB_NAME` · `DB_USER` · `DB_PASSWORD` | Datenbankverbindung | `localhost` · `3306` · – · – · leer |
| `DB_TABLE_PREFIX` | Präfix für alle Tabellen | leer |
| `MASTER_KEY` | 32 Zufallsbytes, Base64 (**Pflicht**) | – |
| `MASTER_KEY_ID` | Kennung des aktiven Master Keys | `k1` |
| `MASTER_KEYS_PREVIOUS` | Frühere Keys während einer Rotation (`id:base64,…`) | leer |
| `PYTHON_BIN` · `EXCEL_TEMPLATE_PATH` | Python-Aufruf und Pfad der Excel-Vorlage | `python3` · `./excel/templates/…` |

Vorlagen: [`.env.example`](.env.example) (ohne Docker) und [`.env.docker.example`](.env.docker.example) (Docker).

### Secrets aus Infisical laden (optional)

Statt `MASTER_KEY` und Datenbankzugang in der `.env` zu halten, kann die App sie beim Start aus [Infisical](https://infisical.com) lesen (Cloud oder selbst gehostet).

1. In Infisical im Projekt die Secrets mit denselben Namen wie oben anlegen, z. B. `MASTER_KEY`, `MASTER_KEY_ID`, `DB_PASSWORD`.
   **Bei einer bestehenden Installation genau den bisherigen `MASTER_KEY` übernehmen**, sonst sind die Daten nicht lesbar.
2. Eine **Machine Identity** mit *Universal Auth* erstellen und ihr nur Leserechte auf dieses Projekt, diese Umgebung und diesen Pfad geben.
3. In `.env` eintragen und die App neu starten:

| Variable | Bedeutung | Standard |
|---|---|---|
| `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID` · `INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET` | Zugangsdaten der Machine Identity | – |
| `INFISICAL_PROJECT_ID` | Projekt-ID | – |
| `INFISICAL_ENVIRONMENT` · `INFISICAL_SECRET_PATH` | Umgebung (Slug) und Ordner | `prod` · `/` |
| `INFISICAL_DOMAIN` | Cloud USA: leer lassen · Cloud EU: `https://eu.infisical.com` · selbst gehostet: Adresse der eigenen Instanz, z. B. `https://infisical.example.com` | `https://us.infisical.com` |

- Übernommen werden `APP_ORIGIN`, `TRUST_PROXY`, `COOKIE_SECURE`, `SESSION_TTL_HOURS`, `LOG_LEVEL`, `DB_*` und `MASTER_*`. Werte aus Infisical haben **Vorrang** vor der `.env`, alles andere wird ignoriert.
- Ist Infisical beim Start nicht erreichbar oder der Zugang ungültig, startet die App nicht. Eine laufende App braucht Infisical nicht. Geänderte Werte gelten nach einem Neustart.
- Docker: `DB_PASSWORD` und `DB_ROOT_PASSWORD` braucht auch der mitgelieferte Datenbank-Container, sie bleiben daher in der `.env`. `MASTER_KEY` kann dort leer bleiben. Mit eigener Datenbank kann auch `DB_PASSWORD` nach Infisical.
- Den `MASTER_KEY` weiterhin zusätzlich außerhalb von Infisical sichern.

---

## Sicherheit

- **Verschlüsselung:** Alle persönlichen Arbeitszeitdaten werden pro Benutzer mit AES-256-GCM verschlüsselt. Jeder Benutzer hat einen eigenen Datenschlüssel, der durch den Master Key geschützt ist. Jeder Datensatz hat eigenen Nonce und Authentifizierungstag, Manipulationen werden erkannt. Eine Rotation des Master Keys ist vorgesehen.
- **Kein Admin-Zugriff auf Daten:** Auch Administratoren können die Arbeitszeitdaten anderer Benutzer nicht entschlüsseln oder abrufen.
- **Anmeldung:** Passwörter mit Argon2id gehasht, serverseitige Sitzungen mit HttpOnly-/SameSite-Cookies, CSRF-Schutz, Rate Limiting bei Anmeldung und Registrierung.
- **Mandantentrennung:** Jede Abfrage ist an die Benutzer-ID gebunden, IDOR-Prüfungen sind Teil der Tests.
- **Excel-Upload:** Makros, externe Verknüpfungen und Zip-Bomben werden abgelehnt, Texte werden nie als Formel geschrieben.

Grenzen der Verschlüsselung, Umgang mit Master Key und Backups: [docs/SECURITY.md](docs/SECURITY.md).

## LDAP / Active Directory

Optional unter *Administration → LDAP* bzw. *Active Directory*: Server, Port (636), Sicherheit (LDAPS oder StartTLS; unverschlüsselt ist nicht möglich), Base DN, Bind DN und Bind-Passwort (wird verschlüsselt gespeichert und nie angezeigt), Suchfilter mit `{{username}}`, Attribute und optional Gruppenfilter. Dann **Verbindung testen**, **Speichern**, **Aktivieren**.

Verzeichnisbenutzer erhalten nie automatisch Administratorrechte, die lokale Anmeldung bleibt immer verfügbar. Ausführlich: [docs/LDAP.md](docs/LDAP.md).

## Backup & Wiederherstellung

Ein vollständiges Backup besteht aus **zwei getrennt aufzubewahrenden Teilen**:

1. **Datenbank** (enthält nur verschlüsselte Arbeitszeitdaten):
   ```bash
   mysqldump -h localhost -u azb -p --single-transaction --routines azb > backup.sql
   # Docker:
   docker compose exec db sh -c 'mariadb-dump -u"$MARIADB_USER" -p"$MARIADB_PASSWORD" --single-transaction "$MARIADB_DATABASE"' > backup.sql
   ```
2. **Master Key** (`MASTER_KEY`, `MASTER_KEY_ID`, gegebenenfalls `MASTER_KEYS_PREVIOUS`), sicher und getrennt vom Dump.

Wiederherstellung: Datenbank einspielen, mit **demselben** Master Key starten. Ein Dump ohne passenden Master Key ist nicht entschlüsselbar. Zusätzlich lohnt sich ein regelmäßiger Excel-Export (*Export → Gesamte Aufzeichnung*) als lesbare Sicherung und die persönliche Schlüsselsicherung unter *Einstellungen → Schlüssel*.

## Update

```bash
# Docker
docker compose pull && docker compose up -d

# ohne Docker
# laufende App vorher beenden, danach neu starten
git pull && npm install && python3 -m pip install -r excel/requirements.txt
npm run build && npm start
```

Vorher ein Backup anlegen (siehe oben). Migrationen sind additiv und laufen beim Start automatisch.

**Master Key rotieren:** neuen Key mit `npm run genkey` (oder `openssl rand -base64 32`) erzeugen, den alten als `MASTER_KEYS_PREVIOUS=k1:<alter-key>` eintragen, den neuen als `MASTER_KEY` mit `MASTER_KEY_ID=k2` setzen und `npm run rotate-master-key` ausführen. Danach `MASTER_KEYS_PREVIOUS` wieder leeren. Mit Docker: `docker compose exec app node .output/cli/rotate-master-key.mjs`.

## Tests

```bash
npm test             # shared, App (Server und Oberfläche) und Excel
npm run typecheck
```

Die Server-Tests laufen gegen die konfigurierte Datenbank, aber ausschließlich mit dem Tabellenpräfix `test_`. Produktivtabellen werden nicht berührt.

## Projektstruktur

```
shared/          Datenmodelle (API-Vertrag), Berechnungslogik, Tests
app/             TanStack-Start-Anwendung
  src/routes/      Seiten (TanStack Router, dateibasiert) und die API-Route /api/*
  src/server/      REST-API (Hono), Drizzle-Schema und Migrationen, Verschlüsselung, Auth, LDAP, Excel-Brücke
  src/pages/       Seiten-Komponenten, dazu components/, hooks/, providers/
  scripts/         Werkzeuge, z. B. Master-Key-Rotation
  tests/           Server-Integrationstests (echte Datenbank, Präfix test_)
excel/           Python-Export/-Import, Originalvorlage, pytest
docker/          Startskript des Containers
docs/       Dokumentation
```

## Dokumentation

[Architektur & API](docs/ARCHITECTURE.md) ·
[Sicherheit & Verschlüsselung](docs/SECURITY.md) ·
[Excel-Zuordnung](docs/EXCEL.md) ·
[LDAP/AD](docs/LDAP.md) ·
[Server](docs/BACKEND.md) ·
[Oberfläche](docs/FRONTEND.md) ·
[Testkonzept](docs/TESTKONZEPT.md) ·
[QA-Bericht](docs/QA-BERICHT.md)
