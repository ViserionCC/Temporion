import { createRouter } from '@tanstack/react-router';
import { createServerOnlyFn } from '@tanstack/react-start';
import { routeTree } from './routeTree.gen';

/** CSP-Nonce der aktuellen Anfrage (nur auf dem Server; im Browser undefined). */
const requestNonce = createServerOnlyFn(async () => (await import('@/server/nonce')).currentNonce());

export async function getRouter() {
  const nonce = typeof window === 'undefined' ? await requestNonce() : undefined;
  return createRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: 'intent',
    ssr: nonce ? { nonce } : undefined,
    // Query-Werte bleiben Strings (?jahr=2026&monat=3), wie bei URLSearchParams
    parseSearch: (s) => Object.fromEntries(new URLSearchParams(s.startsWith('?') ? s.slice(1) : s)),
    stringifySearch: (o) => {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null) p.set(k, String(v));
      const str = p.toString();
      return str ? `?${str}` : '';
    },
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: Awaited<ReturnType<typeof getRouter>>;
  }
}
