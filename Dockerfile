# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------
# Temporion (Arbeitszeiterfassung) – Container-Image (Frontend + API + Excel-Export in einem)
#   docker build -t temporion .
# Die Datenbank (MySQL/MariaDB) ist NICHT enthalten – siehe docker-compose.yml.
# ---------------------------------------------------------------------------

# ---- 1. Build: Frontend (Vite) und Backend (tsup) bauen -------------------
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci
COPY shared shared
COPY backend backend
COPY frontend frontend
RUN npm run build
# Nur Produktions-Abhängigkeiten des Backends für das Laufzeit-Image
RUN rm -rf node_modules && npm ci --omit=dev --workspace=backend

# ---- 2. Laufzeit ------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3001 \
    PYTHON_BIN=/opt/venv/bin/python \
    PIP_NO_CACHE_DIR=1
# Python für den Excel-Export (openpyxl liest/füllt die Originalvorlage)
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv tini \
 && rm -rf /var/lib/apt/lists/*
COPY excel/requirements.txt /tmp/requirements.txt
RUN python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir "openpyxl>=3.1,<4" "defusedxml>=0.7" \
 && rm /tmp/requirements.txt

WORKDIR /app
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/backend/package.json backend/package.json
COPY --from=build /app/backend/dist backend/dist
COPY --from=build /app/frontend/dist frontend/dist
COPY excel/azb_excel excel/azb_excel
COPY excel/templates excel/templates
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh && chown -R node:node /app

USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
