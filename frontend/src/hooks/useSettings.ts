import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PublicUser, UserSettings } from '@azb/shared';
import { mergeSettings } from '@azb/shared';
import { api } from '@/lib/api';
import { useAuth } from '@/providers/AuthProvider';

export const SETTINGS_KEY = ['settings'] as const;

export function useSettings() {
  const { user } = useAuth();
  return useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: async () => mergeSettings(await api<UserSettings>('/settings')),
    enabled: !!user,
    staleTime: 5 * 60_000,
  });
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<UserSettings>) => api<UserSettings>('/settings', { method: 'PUT', body: patch }),
    onSuccess: (data) => {
      qc.setQueryData(SETTINGS_KEY, mergeSettings(data));
      // Soll-Zeiten/Feiertage wirken auf alle Berechnungen
      void qc.invalidateQueries({ queryKey: ['days'] });
      void qc.invalidateQueries({ queryKey: ['day'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      void qc.invalidateQueries({ queryKey: ['features'] });
    },
  });
}

export function useUpdateProfile() {
  const { setUser } = useAuth();
  return useMutation({
    mutationFn: (body: { username?: string; email?: string }) =>
      api<{ user: PublicUser }>('/profile', { method: 'PUT', body }),
    onSuccess: ({ user }) => setUser(user),
  });
}

export function useChangePassword() {
  return useMutation({
    mutationFn: (body: { currentPassword: string; newPassword: string; newPasswordConfirm: string }) =>
      api<void>('/auth/password', { method: 'PUT', body }),
  });
}
