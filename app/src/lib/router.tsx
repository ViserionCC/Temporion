/**
 * Dünne Schicht über TanStack Router mit der kleinen Schnittstelle, die die Seiten nutzen
 * (Pfad-Strings mit optionaler Query, `navigate(-1)`, URLSearchParams). Dadurch bleiben die Seiten
 * unabhängig von den typisierten Route-Pfaden.
 */
import { useCallback, useEffect, useMemo, useRef, type ComponentProps, type ReactNode } from 'react';
import { Link as TLink, Outlet, useParams as useTParams, useRouter, useRouterState } from '@tanstack/react-router';

export { Outlet };

type State = Record<string, unknown>;

function split(to: string): { path: string; search?: Record<string, string>; hash?: string } {
  const h = to.indexOf('#');
  const hash = h >= 0 ? to.slice(h + 1) : undefined;
  const rest = h >= 0 ? to.slice(0, h) : to;
  const q = rest.indexOf('?');
  const path = (q >= 0 ? rest.slice(0, q) : rest) || '/';
  const search = q >= 0 ? Object.fromEntries(new URLSearchParams(rest.slice(q + 1))) : undefined;
  return { path, search, hash };
}

type LinkProps = Omit<ComponentProps<'a'>, 'href'> & { to: string; replace?: boolean; state?: State };

export function Link({ to, ...rest }: LinkProps) {
  const { path, search, hash } = split(to);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return <TLink {...(rest as any)} to={path as any} search={search as any} hash={hash} />;
}

type NavLinkProps = Omit<LinkProps, 'className' | 'children'> & {
  end?: boolean;
  className?: string | ((s: { isActive: boolean }) => string);
  children?: ReactNode | ((s: { isActive: boolean }) => ReactNode);
};

export function NavLink({ to, end, className, children, ...rest }: NavLinkProps) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { path } = split(to);
  const base = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  const isActive = pathname === base || (!end && base !== '/' && pathname.startsWith(`${base}/`));
  return (
    <Link to={to} className={typeof className === 'function' ? className({ isActive }) : className} aria-current={isActive ? 'page' : undefined} {...rest}>
      {typeof children === 'function' ? children({ isActive }) : children}
    </Link>
  );
}

export function useNavigate() {
  const router = useRouter();
  return useCallback(
    (to: string | number, opts?: { replace?: boolean; state?: State }) => {
      if (typeof to === 'number') {
        router.history.go(to);
        return;
      }
      const { path, search, hash } = split(to);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      void router.navigate({ to: path as any, search: search as any, hash, replace: opts?.replace, state: opts?.state as any });
    },
    [router],
  );
}

export function Navigate({ to, replace, state }: { to: string; replace?: boolean; state?: State }) {
  const navigate = useNavigate();
  const done = useRef(false);
  useEffect(() => {
    // Nur einmal pro Einhängen: beim Wechsel der Route rendert die alte Seite noch einmal mit neuer Adresse
    // und würde sonst den Zielzustand (z. B. `from`) überschreiben.
    if (done.current) return;
    done.current = true;
    navigate(to, { replace, state });
  }, [navigate, to, replace, state]);
  return null;
}

export function useLocation(): { pathname: string; search: string; hash: string; state: State | null } {
  const loc = useRouterState({ select: (s) => s.location });
  return useMemo(
    () => ({ pathname: loc.pathname, search: loc.searchStr ?? '', hash: loc.hash ? `#${loc.hash}` : '', state: (loc.state as unknown as State) ?? null }),
    [loc],
  );
}

type ParamsInit = URLSearchParams | Record<string, string>;
type SetParams = (next: ParamsInit | ((prev: URLSearchParams) => ParamsInit), opts?: { replace?: boolean }) => void;

export function useSearchParams(): [URLSearchParams, SetParams] {
  const router = useRouter();
  const search = useRouterState({ select: (s) => s.location.search }) as Record<string, unknown>;
  const params = useMemo(() => new URLSearchParams(Object.entries(search).map(([k, v]) => [k, String(v)])), [search]);
  const set = useCallback<SetParams>(
    (next, opts) => {
      const current = new URLSearchParams(Object.entries(router.state.location.search as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
      const resolved = new URLSearchParams(typeof next === 'function' ? next(current) : next);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      void router.navigate({ to: router.state.location.pathname as any, search: Object.fromEntries(resolved) as any, replace: opts?.replace });
    },
    [router],
  );
  return [params, set];
}

export function useParams(): Record<string, string | undefined> {
  return useTParams({ strict: false }) as Record<string, string | undefined>;
}
