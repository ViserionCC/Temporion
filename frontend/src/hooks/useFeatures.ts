import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FeatureFlags, FeaturesInfo } from '@azb/shared';
import { api } from '@/lib/api';

export const FEATURES_KEY = ['features'] as const;

/** Wirksame Funktionen des angemeldeten Benutzers (bis zum Laden: alles an, damit nichts flackert). */
export function useFeatures() {
  const q = useQuery({ queryKey: FEATURES_KEY, queryFn: () => api<FeaturesInfo>('/features'), staleTime: 60_000 });
  const all: FeatureFlags = { compTime: true, overtime: true };
  return { ...q, effective: q.data?.effective ?? all, org: q.data?.org ?? all };
}

export function useSaveOrgFeatures() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: FeatureFlags) => api<FeatureFlags>('/admin/features', { method: 'PUT', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: FEATURES_KEY }),
  });
}
