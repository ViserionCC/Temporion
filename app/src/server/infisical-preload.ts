/** `node --import ./.output/cli/infisical.mjs .output/server/index.mjs`: lädt Infisical, bevor der Server die Konfiguration liest. */
import { isMainThread } from 'node:worker_threads';
import { loadInfisicalOrExit } from './infisical';

if (isMainThread) await loadInfisicalOrExit();
