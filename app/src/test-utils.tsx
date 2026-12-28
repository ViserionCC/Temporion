import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter, type AnyRoute } from '@tanstack/react-router';

const searchConfig = {
  parseSearch: (s: string) => Object.fromEntries(new URLSearchParams(s.startsWith('?') ? s.slice(1) : s)),
  stringifySearch: (o: Record<string, unknown>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null) p.set(k, String(v));
    return p.toString() ? `?${p.toString()}` : '';
  },
};

/** Rendert `ui` auf der Startseite eines Memory-Routers (Navigationshooks funktionieren). Der Router ist vor dem Rendern geladen. */
export async function renderWithRouter(ui: ReactNode, opts: { path?: string } = {}) {
  const root = createRootRoute({ component: Outlet });
  const index = createRoute({ getParentRoute: () => root, path: '/', component: () => <>{ui}</> });
  const splat = createRoute({ getParentRoute: () => root, path: '$', component: () => <>{ui}</> });
  return renderRoutes(root, [index, splat], opts.path ?? '/');
}

/** Rendert einen fertig definierten Routenbaum (für Guard-Tests) ab `path`. */
export async function renderRoutes(root: AnyRoute, children: AnyRoute[], path: string, wrap: (n: ReactNode) => ReactNode = (n) => n) {
  const router = createRouter({
    routeTree: root.addChildren(children),
    history: createMemoryHistory({ initialEntries: [path] }),
    ...searchConfig,
  });
  await router.load();
  return render(<>{wrap(<RouterProvider router={router} />)}</>);
}
