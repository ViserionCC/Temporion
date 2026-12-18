import { defineConfig } from 'tsup';

export default defineConfig({
  // Benannte Einträge ⇒ dist/server.js, dist/migrate.js, dist/rotate-master-key.js
  entry: {
    server: 'src/server.ts',
    migrate: 'src/db/migrate.ts',
    'rotate-master-key': 'scripts/rotate-master-key.ts',
  },
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // @azb/shared wird mitgebündelt (TypeScript-Quellen)
  noExternal: ['@azb/shared'],
});
