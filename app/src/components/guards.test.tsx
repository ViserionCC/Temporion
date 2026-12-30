import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { Outlet, createRootRoute, createRoute } from '@tanstack/react-router';
import { renderRoutes } from '@/test-utils';
import type { PublicUser } from '@azb/shared';
import { AuthContext, type AuthContextValue } from '@/providers/AuthProvider';
import { useLocation } from '@/lib/router';
import { RequireAdmin, RequireAuth } from './guards';

function authValue(user: PublicUser | null, overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  return {
    user,
    status: { setupRequired: false, registrationEnabled: false, ldapEnabled: false, adEnabled: false },
    isLoading: false,
    statusError: null,
    login: async () => user!,
    register: async () => user!,
    logout: async () => {},
    setUser: () => {},
    refreshStatus: () => {},
    ...overrides,
  };
}

const baseUser: PublicUser = { id: 2, username: 'maria', email: 'm@example.at', role: 'user', authSource: 'local', organizationId: null };

async function renderAt(path: string, value: AuthContextValue) {
  const root = createRootRoute({ component: Outlet });
  const page = (text: string) => () => <p>{text}</p>;
  const login = createRoute({ getParentRoute: () => root, path: '/login', component: page('Anmeldeseite') });
  const register = createRoute({ getParentRoute: () => root, path: '/register', component: page('Registrierungsseite') });
  const auth = createRoute({ getParentRoute: () => root, id: 'auth', component: () => <RequireAuth /> });
  const dashboard = createRoute({ getParentRoute: () => auth, path: '/', component: page('Dashboard') });
  const adminGuard = createRoute({ getParentRoute: () => auth, id: 'adminGuard', component: () => <RequireAdmin /> });
  const admin = createRoute({ getParentRoute: () => adminGuard, path: '/admin', component: page('Adminbereich') });
  return renderRoutes(root, [login, register, auth.addChildren([dashboard, adminGuard.addChildren([admin])])], path, (n) => (
    <AuthContext.Provider value={value}>{n}</AuthContext.Provider>
  ));
}

describe('Route-Guards', () => {
  it('merkt sich die ursprüngliche Adresse samt Query für die Rückkehr nach der Anmeldung', async () => {
    const root = createRootRoute({ component: Outlet });
    const seen: unknown[] = [];
    const LoginProbe = () => {
      const l = useLocation();
      seen.push(l.state);
      return <p>Anmeldeseite</p>;
    };
    const login = createRoute({ getParentRoute: () => root, path: '/login', component: LoginProbe });
    const auth = createRoute({ getParentRoute: () => root, id: 'auth', component: () => <RequireAuth /> });
    const cal = createRoute({ getParentRoute: () => auth, path: '/kalender', component: () => <p>Kalender</p> });
    await renderRoutes(root, [login, auth.addChildren([cal])], '/kalender?jahr=2026&monat=11', (n) => (
      <AuthContext.Provider value={authValue(null)}>{n}</AuthContext.Provider>
    ));
    expect(await screen.findByText('Anmeldeseite')).toBeInTheDocument();
    expect((seen.at(-1) as { from?: string } | null)?.from).toBe('/kalender?jahr=2026&monat=11');
  });

  it('Admin-Route: normale Benutzer werden zum Dashboard umgeleitet', async () => {
    await renderAt('/admin', authValue(baseUser));
    expect(screen.queryByText('Adminbereich')).not.toBeInTheDocument();
    expect(await screen.findByText('Dashboard')).toBeInTheDocument();
  });

  it('Admin-Route: Administratoren sehen den Adminbereich', async () => {
    await renderAt('/admin', authValue({ ...baseUser, role: 'admin' }));
    expect(await screen.findByText('Adminbereich')).toBeInTheDocument();
  });

  it('ohne Sitzung → Anmeldung', async () => {
    await renderAt('/admin', authValue(null));
    expect(await screen.findByText('Anmeldeseite')).toBeInTheDocument();
    expect(screen.queryByText('Adminbereich')).not.toBeInTheDocument();
  });

  it('ohne Sitzung bei Ersteinrichtung → Registrierung', async () => {
    await renderAt('/', authValue(null, { status: { setupRequired: true, registrationEnabled: true, ldapEnabled: false, adEnabled: false } }));
    expect(await screen.findByText('Registrierungsseite')).toBeInTheDocument();
  });
});
