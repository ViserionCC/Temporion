import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, buildUrl } from '@/lib/api';

export interface Branding {
  accentColor: string | null;
  appName: string;
  hasLogo: boolean;
  logoVersion: number;
}

const KEY = ['branding'] as const;

export function useBranding() {
  return useQuery({
    queryKey: KEY,
    queryFn: () => api<Branding>('/branding', { skipAuthRedirect: true }),
    staleTime: 60_000,
  });
}

/** Mitgeliefertes Standard-Logo (statische Datei der Anwendung, kein Upload). */
export const DEFAULT_LOGO_URL = '/logo.svg';

/** Eigenes Logo des Administrators, sonst das Standard-Logo. */
export function logoUrl(b: Branding | undefined): string {
  return b?.hasLogo ? buildUrl('/branding/logo', { v: b.logoVersion }) : DEFAULT_LOGO_URL;
}

export function useSaveBranding() {
  const qc = useQueryClient();
  const done = (b: Branding) => qc.setQueryData(KEY, b);
  return {
    accent: useMutation({
      mutationFn: (accentColor: string | null) => api<Branding>('/admin/branding', { method: 'PUT', body: { accentColor } }),
      onSuccess: done,
    }),
    appName: useMutation({
      mutationFn: (appName: string | null) => api<Branding>('/admin/branding/name', { method: 'PUT', body: { appName } }),
      onSuccess: done,
    }),
    uploadLogo: useMutation({
      mutationFn: (file: File) => {
        const fd = new FormData();
        fd.append('file', file);
        return api<Branding>('/admin/branding/logo', { method: 'POST', body: fd });
      },
      onSuccess: done,
    }),
    removeLogo: useMutation({
      mutationFn: () => api<Branding>('/admin/branding/logo', { method: 'DELETE' }),
      onSuccess: done,
    }),
  };
}
