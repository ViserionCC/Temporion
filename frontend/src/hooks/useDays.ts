import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DayInput, DaySummary, ISODate } from '@azb/shared';
import { api, ApiError } from '@/lib/api';

export function useDays(from: ISODate, to: ISODate) {
  return useQuery({
    queryKey: ['days', from, to],
    queryFn: ({ signal }) => api<DaySummary[]>('/days', { query: { from, to }, signal }),
    placeholderData: keepPreviousData,
  });
}

export function useDay(date: ISODate | null) {
  return useQuery({
    queryKey: ['day', date],
    enabled: !!date,
    queryFn: async ({ signal }) => {
      try {
        return await api<DaySummary>(`/days/${date}`, { signal });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
  });
}

function useInvalidateDayData() {
  const qc = useQueryClient();
  return (date: ISODate) => {
    void qc.invalidateQueries({ queryKey: ['days'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
    void qc.invalidateQueries({ queryKey: ['day', date] });
  };
}

export function useSaveDay() {
  const qc = useQueryClient();
  const invalidate = useInvalidateDayData();
  return useMutation({
    mutationFn: ({ date, input }: { date: ISODate; input: DayInput }) =>
      api<DaySummary>(`/days/${date}`, { method: 'PUT', body: input }),
    onSuccess: (data, { date }) => {
      qc.setQueryData(['day', date], data);
      invalidate(date);
    },
  });
}

export function useDeleteDay() {
  const invalidate = useInvalidateDayData();
  return useMutation({
    mutationFn: (date: ISODate) => api<void>(`/days/${date}`, { method: 'DELETE' }),
    onSuccess: (_d, date) => invalidate(date),
  });
}
