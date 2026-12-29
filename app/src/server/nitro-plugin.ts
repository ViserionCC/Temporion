import { definePlugin } from 'nitro';
import { ensureStarted, shutdown } from './startup';

// Eifrig starten (Fehler sofort im Log); Requests starten bei Bedarf erneut.
export default definePlugin((nitroApp) => {
  void ensureStarted().catch(() => undefined);
  nitroApp.hooks.hook('close', () => shutdown());
});
