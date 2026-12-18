import { useQuery } from '@tanstack/react-query';
import type { DashboardData } from '@azb/shared';
import { api } from '@/lib/api';

export function useDashboard() {
  return useQuery({
    queryKey: ['dashboard'],
    queryFn: ({ signal }) => api<DashboardData>('/dashboard', { signal }),
  });
}
