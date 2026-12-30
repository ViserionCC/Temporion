import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from '@/lib/router';
import { useAuth } from '@/providers/AuthProvider';
import { FullScreenLoader } from './FullScreenLoader';
import { ServerUnavailable } from './ServerUnavailable';

/** Nur angemeldete Benutzer. Ohne Sitzung → /login (bzw. /register bei Ersteinrichtung). */
export function RequireAuth({ children }: { children?: ReactNode }) {
  const { user, status, isLoading, statusError } = useAuth();
  const location = useLocation();
  if (isLoading) return <FullScreenLoader />;
  if (!user && statusError) return <ServerUnavailable />;
  if (!user) {
    const target = status?.setupRequired ? '/register' : '/login';
    return <Navigate to={target} replace state={{ from: location.pathname + location.search }} />;
  }
  return children ? <>{children}</> : <Outlet />;
}

/** Administratoren und Organisationsadmins; was sie dort sehen, entscheidet AdminPage (das Backend prüft zusätzlich serverseitig). */
export function RequireAdmin({ children }: { children?: ReactNode }) {
  const { user, isLoading } = useAuth();
  if (isLoading) return <FullScreenLoader />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role === 'user') return <Navigate to="/" replace state={{ forbidden: true }} />;
  return children ? <>{children}</> : <Outlet />;
}

/** Anmelde-/Registrierungsseiten: angemeldete Benutzer → Startseite */
export function PublicOnly({ children }: { children?: ReactNode }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();
  if (isLoading) return <FullScreenLoader />;
  if (user) {
    const from = (location.state as { from?: string } | null)?.from;
    return <Navigate to={from && from.startsWith('/') ? from : '/'} replace />;
  }
  return children ? <>{children}</> : <Outlet />;
}
