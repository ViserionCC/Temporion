import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { PublicUser } from '@azb/shared';
import { AuthContext, type AuthContextValue } from '@/providers/AuthProvider';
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

const baseUser: PublicUser = { id: 2, username: 'maria', email: 'm@example.at', role: 'user', authSource: 'local' };

function renderAt(path: string, value: AuthContextValue) {
  return render(
    <AuthContext.Provider value={value}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/login" element={<p>Anmeldeseite</p>} />
          <Route path="/register" element={<p>Registrierungsseite</p>} />
          <Route element={<RequireAuth />}>
            <Route path="/" element={<p>Dashboard</p>} />
            <Route element={<RequireAdmin />}>
              <Route path="/admin" element={<p>Adminbereich</p>} />
            </Route>
          </Route>
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

describe('Route-Guards', () => {
  it('Admin-Route: normale Benutzer werden zum Dashboard umgeleitet', () => {
    renderAt('/admin', authValue(baseUser));
    expect(screen.queryByText('Adminbereich')).not.toBeInTheDocument();
    expect(screen.getByText('Dashboard')).toBeInTheDocument();
  });

  it('Admin-Route: Administratoren sehen den Adminbereich', () => {
    renderAt('/admin', authValue({ ...baseUser, role: 'admin' }));
    expect(screen.getByText('Adminbereich')).toBeInTheDocument();
  });

  it('ohne Sitzung → Anmeldung', () => {
    renderAt('/admin', authValue(null));
    expect(screen.getByText('Anmeldeseite')).toBeInTheDocument();
    expect(screen.queryByText('Adminbereich')).not.toBeInTheDocument();
  });

  it('ohne Sitzung bei Ersteinrichtung → Registrierung', () => {
    renderAt('/', authValue(null, { status: { setupRequired: true, registrationEnabled: true, ldapEnabled: false, adEnabled: false } }));
    expect(screen.getByText('Registrierungsseite')).toBeInTheDocument();
  });
});
