/** Pro-Request-Nonce für die CSP (Inline-Skripte von TanStack Start). Nur auf dem Server verwenden. */
import { AsyncLocalStorage } from 'node:async_hooks';

export const nonceStore = new AsyncLocalStorage<{ nonce: string }>();
export const currentNonce = (): string | undefined => nonceStore.getStore()?.nonce;
