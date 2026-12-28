#!/bin/sh
# Startet die App: erst Datenbank-Migrationen (idempotent, fasst nur eigene Tabellen an), dann den Server.
set -e
cd /app
if [ -z "$MASTER_KEY" ]; then
  echo "FEHLER: MASTER_KEY ist nicht gesetzt (32 Zufallsbytes, Base64). Erzeugen: openssl rand -base64 32" >&2
  exit 1
fi
echo "Datenbank-Migrationen …"
node .output/cli/migrate.mjs
echo "Server startet auf Port ${PORT:-3001}"
exec node .output/server/index.mjs
