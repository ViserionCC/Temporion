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
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: Awaited<ReturnType<typeof getRouter>>;
  }
}
