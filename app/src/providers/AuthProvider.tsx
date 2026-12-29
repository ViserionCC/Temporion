import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AuthStatus, PublicUser } from '@azb/shared';
import { api, ApiError, setUnauthorizedHandler } from '@/lib/api';

export interface LoginInput {
  username: string;
  password: string;
  method?: 'local' | 'ldap' | 'ad' | 'auto';
}
export interface RegisterInput {
  username: string;
  email: string;
  password: string;
  passwordConfirm: string;
}

export interface AuthContextValue {
  user: PublicUser | null;
  status: AuthStatus | null;
  isLoading: boolean;
  statusError: unknown;
  login: (input: LoginInput) => Promise<PublicUser>;
  register: (input: RegisterInput) => Promise<PublicUser>;
  logout: () => Promise<void>;
  setUser: (user: PublicUser) => void;
  refreshStatus: () => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export const ME_KEY = ['auth', 'me'] as const;
export const STATUS_KEY = ['auth', 'status'] as const;

async function fetchMe(): Promise<PublicUser | null> {
  try {
    const res = await api<{ user: PublicUser }>('/auth/me', { skipAuthRedirect: true });
    return res.user;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();

  const statusQuery = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => api<AuthStatus>('/auth/status', { skipAuthRedirect: true }),
    staleTime: 60_000,
  });
  const meQuery = useQuery({ queryKey: ME_KEY, queryFn: fetchMe, staleTime: 5 * 60_000, retry: false });

  useEffect(() => {
    // 401 bei einer beliebigen Anfrage: Sitzung abgelaufen → Benutzer abmelden (Route-Guard leitet zur Anmeldung)
    setUnauthorizedHandler(() => {
      if (qc.getQueryData(ME_KEY)) {
        qc.setQueryData(ME_KEY, null);
        qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' });
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [qc]);

  const loginMut = useMutation({
    mutationFn: (input: LoginInput) =>
      api<{ user: PublicUser }>('/auth/login', { method: 'POST', body: input, skipAuthRedirect: true }),
  });
  const registerMut = useMutation({
    mutationFn: (input: RegisterInput) =>
      api<{ user: PublicUser }>('/auth/register', { method: 'POST', body: input, skipAuthRedirect: true }),
  });

  const loginAsync = loginMut.mutateAsync;
  const registerAsync = registerMut.mutateAsync;

  const value = useMemo<AuthContextValue>(() => ({
    user: meQuery.data ?? null,
    status: statusQuery.data ?? null,
    isLoading: meQuery.isPending || statusQuery.isPending,
    statusError: statusQuery.error ?? meQuery.error,
    login: async (input) => {
      const { user } = await loginAsync(input);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' });
      qc.setQueryData(ME_KEY, user);
      return user;
    },
    register: async (input) => {
      const { user } = await registerAsync(input);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' });
      qc.setQueryData(ME_KEY, user);
      void qc.invalidateQueries({ queryKey: STATUS_KEY });
      return user;
    },
    logout: async () => {
      try {
        await api('/auth/logout', { method: 'POST', skipAuthRedirect: true });
      } finally {
        qc.setQueryData(ME_KEY, null);
        qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' });
      }
    },
    setUser: (user) => qc.setQueryData(ME_KEY, user),
    refreshStatus: () => void qc.invalidateQueries({ queryKey: STATUS_KEY }),
  }), [meQuery.data, meQuery.isPending, meQuery.error, statusQuery.data, statusQuery.isPending, statusQuery.error, loginAsync, registerAsync, qc]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth muss innerhalb von AuthProvider verwendet werden.');
  return ctx;
}
