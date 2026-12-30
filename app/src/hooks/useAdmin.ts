import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AdminUser, AuditLogEntry, LdapConfigInput, LdapConfigView, LdapKind, LdapTestResult, Organization, Role, SystemInfo,
  SystemSettings,
} from '@azb/shared';
import { api } from '@/lib/api';
import { STATUS_KEY } from '@/providers/AuthProvider';

const ORG_KEY = ['admin', 'organizations'] as const;

export interface AdminUserPatch {
  active?: boolean;
  role?: Role;
  organizationId?: number | null;
}

/** Nur für Systemadministratoren (`enabled` = false für Organisationsadmins). */
export function useOrganizations(enabled = true) {
  return useQuery({ queryKey: ORG_KEY, enabled, queryFn: () => api<Organization[]>('/admin/organizations') });
}

function useOrganizationMutation<V, R>(mutationFn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn, onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }) });
}
export const useCreateOrganization = () =>
  useOrganizationMutation((name: string) => api<Organization>('/admin/organizations', { method: 'POST', body: { name } }));
export const useRenameOrganization = () =>
  useOrganizationMutation(({ id, name }: { id: number; name: string }) => api<Organization>(`/admin/organizations/${id}`, { method: 'PUT', body: { name } }));
export const useDeleteOrganization = () =>
  useOrganizationMutation((id: number) => api<void>(`/admin/organizations/${id}`, { method: 'DELETE' }));

export function useAdminUsers() {
  return useQuery({ queryKey: ['admin', 'users'], queryFn: () => api<AdminUser[]>('/admin/users') });
}

export function useUpdateAdminUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: AdminUserPatch }) =>
      api<AdminUser>(`/admin/users/${id}`, { method: 'PATCH', body: patch }),
    onSuccess: (user) => {
      qc.setQueryData<AdminUser[]>(['admin', 'users'], (old) => old?.map((u) => (u.id === user.id ? user : u)));
      void qc.invalidateQueries({ queryKey: ['admin', 'audit'] });
      void qc.invalidateQueries({ queryKey: ORG_KEY });
    },
  });
}

export function useDeleteAdminUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api<void>(`/admin/users/${id}`, { method: 'DELETE' }),
    onSuccess: (_d, id) => {
      qc.setQueryData<AdminUser[]>(['admin', 'users'], (old) => old?.filter((u) => u.id !== id));
      void qc.invalidateQueries({ queryKey: ['admin'] });
    },
  });
}

export function useSystemSettings() {
  return useQuery({ queryKey: ['admin', 'system'], queryFn: () => api<SystemSettings>('/admin/system') });
}

export function useUpdateSystemSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SystemSettings) => api<SystemSettings>('/admin/system', { method: 'PUT', body }),
    onSuccess: (data) => {
      qc.setQueryData(['admin', 'system'], data);
      void qc.invalidateQueries({ queryKey: STATUS_KEY });
    },
  });
}

export function useSystemInfo() {
  return useQuery({ queryKey: ['admin', 'system', 'info'], queryFn: () => api<SystemInfo>('/admin/system/info') });
}

export function useDbTest() {
  return useMutation({
    mutationFn: () => api<{ ok: boolean; latencyMs: number; version: string }>('/admin/system/db-test', { method: 'POST' }),
  });
}

export function useAuditLogs(limit: number, offset: number) {
  return useQuery({
    queryKey: ['admin', 'audit', limit, offset],
    queryFn: () => api<{ items: AuditLogEntry[]; total: number }>('/admin/audit-logs', { query: { limit, offset } }),
    placeholderData: keepPreviousData,
  });
}

export function useLdapSettings() {
  return useQuery({
    queryKey: ['admin', 'ldap'],
    queryFn: () => api<{ ldap: LdapConfigView; ad: LdapConfigView }>('/admin/ldap'),
  });
}

export function useSaveLdap(kind: LdapKind) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: LdapConfigInput) => api<LdapConfigView>(`/admin/ldap/${kind}`, { method: 'PUT', body }),
    onSuccess: (view) => {
      qc.setQueryData<{ ldap: LdapConfigView; ad: LdapConfigView }>(['admin', 'ldap'], (old) =>
        old ? { ...old, [kind]: view } : old);
      void qc.invalidateQueries({ queryKey: STATUS_KEY });
    },
  });
}

export function useTestLdap(kind: LdapKind) {
  return useMutation({
    mutationFn: (body: { config?: LdapConfigInput; username?: string; password?: string }) =>
      api<LdapTestResult>(`/admin/ldap/${kind}/test`, { method: 'POST', body }),
  });
}
