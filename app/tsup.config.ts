import { defineConfig } from 'tsup';

// Kommandozeilenwerkzeuge (Migration, Master-Key-Rotation) als eigenständige Dateien neben dem Server-Build:
//   .output/cli/migrate.mjs, .output/cli/rotate-master-key.mjs, .output/cli/infisical.mjs (Vorlader für den Server)
export default defineConfig({
  entry: { infisical: 'src/server/infisical-preload.ts', migrate: 'src/server/db/migrate-cli.ts', 'rotate-master-key': 'scripts/rotate-master-key.ts' },
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  outDir: '.output/cli',
  clean: true,
  sourcemap: false,
  outExtension: () => ({ js: '.mjs' }),
  noExternal: [/.*/], // alles bündeln (Docker-Image braucht keine node_modules für die Werkzeuge)
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
