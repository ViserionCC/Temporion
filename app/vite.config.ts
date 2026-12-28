import { defineConfig } from 'vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import { nitro } from 'nitro/vite';
import viteReact from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadInfisical } from './src/server/infisical';

// Entwicklung: die .env im Projektroot laden (bereits gesetzte Umgebungsvariablen haben Vorrang).
// Der Dev-Server läuft auf 5173, nicht auf dem PORT der Produktion (3001) aus der .env.
// Beim Bauen wird die .env bewusst nicht geladen (keine Geheimnisse in der Build-Umgebung).
if (!process.argv.includes('build')) {
  process.env.PORT ??= '5173';
  const envFile = resolve(import.meta.dirname, '../.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  await loadInfisical();
}

export default defineConfig({
  server: { port: 5173 },
  resolve: { tsconfigPaths: true },
  plugins: [tailwindcss(), tanstackStart(), nitro({
      plugins: ['./src/server/nitro-plugin.ts'],
      // Statische Dateien liefert Nitro vor der Start-Middleware aus: Basis-Header hier setzen
      routeRules: {
        '/assets/**': { headers: { 'x-content-type-options': 'nosniff' } },
        '/logo.svg': { headers: { 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" } },
        '/theme-init.js': { headers: { 'x-content-type-options': 'nosniff' } },
      },
    }), viteReact()],
});
