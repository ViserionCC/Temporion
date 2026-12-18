import { useSearchParams } from 'react-router';
import { endOfMonth, toISODate, todayInTimeZone } from '@azb/shared';
import type { ISODate } from '@azb/shared';

/** Monat/Jahr aus der URL (?jahr=2026&monat=3), Standard: aktueller Monat */
export function useMonthParam(timeZone = 'Europe/Vienna') {
  const [params, setParams] = useSearchParams();
  const today = todayInTimeZone(timeZone);
  const ty = Number(today.slice(0, 4));
  const tm = Number(today.slice(5, 7));
  const y = Number(params.get('jahr'));
  const m = Number(params.get('monat'));
  const year = Number.isInteger(y) && y >= 1970 && y <= 2100 ? y : ty;
  const month = Number.isInteger(m) && m >= 1 && m <= 12 ? m : tm;
  const from: ISODate = toISODate(year, month, 1);
  const to: ISODate = endOfMonth(from);

  const set = (ny: number, nm: number) => {
    const idx = ny * 12 + (nm - 1);
    const yy = Math.floor(idx / 12);
    const mm = (idx % 12) + 1;
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.set('jahr', String(yy));
      n.set('monat', String(mm));
      return n;
    }, { replace: true });
  };

  return {
    year, month, from, to, today,
    isCurrent: year === ty && month === tm,
    setMonth: set,
    prev: () => set(year, month - 1),
    next: () => set(year, month + 1),
    goToday: () => set(ty, tm),
  };
}
