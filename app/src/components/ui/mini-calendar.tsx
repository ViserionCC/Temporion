import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  addDays, daysInMonth, MONTH_NAMES_DE, parseISODate, startOfWeek, toISODate, todayInTimeZone, WEEKDAY_SHORT_DE,
  WEEKDAYS, formatDateDE, weekdayOf,
} from '@azb/shared';
import type { ISODate } from '@azb/shared';
import { cn } from '@/lib/utils';

/** Kompakter Monatskalender zur Datumsauswahl (Tastatur: Tab + Enter) */
export function MiniCalendar({ value, onSelect }: { value: ISODate | null; onSelect: (d: ISODate) => void }) {
  const today = todayInTimeZone();
  const initial = parseISODate(value ?? today);
  const [ym, setYm] = useState({ y: initial.y, m: initial.m });
  const first = toISODate(ym.y, ym.m, 1);
  const gridStart = startOfWeek(first);
  const total = Math.ceil((weekdayOf(first) - 1 + daysInMonth(ym.y, ym.m)) / 7) * 7;
  const days = Array.from({ length: total }, (_, i) => addDays(gridStart, i));

  const move = (delta: number) => {
    const idx = ym.y * 12 + (ym.m - 1) + delta;
    setYm({ y: Math.floor(idx / 12), m: (idx % 12) + 1 });
  };

  return (
    <div className="w-64 select-none">
      <div className="mb-2 flex items-center justify-between">
        <button type="button" onClick={() => move(-1)} className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="Vorheriger Monat">
          <ChevronLeft className="size-4" />
        </button>
        <span className="text-sm font-medium">{MONTH_NAMES_DE[ym.m - 1]} {ym.y}</span>
        <button type="button" onClick={() => move(1)} className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="Nächster Monat">
          <ChevronRight className="size-4" />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center text-[11px] text-muted-foreground">
        {WEEKDAYS.map((w) => <div key={w} className="py-1">{WEEKDAY_SHORT_DE[w]}</div>)}
      </div>
      <div className="grid grid-cols-7 gap-0.5">
        {days.map((d) => {
          const inMonth = parseISODate(d).m === ym.m;
          const selected = d === value;
          const isToday = d === today;
          return (
            <button
              key={d}
              type="button"
              onClick={() => onSelect(d)}
              aria-label={formatDateDE(d)}
              aria-pressed={selected}
              className={cn(
                'h-8 rounded-md text-[13px] tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                inMonth ? 'text-foreground' : 'text-subtle-foreground',
                selected ? 'bg-accent font-semibold text-accent-fg' : 'hover:bg-muted',
                !selected && isToday && 'font-semibold text-accent-text ring-1 ring-inset ring-accent-border',
              )}
            >
              {parseISODate(d).d}
            </button>
          );
        })}
      </div>
    </div>
  );
}
