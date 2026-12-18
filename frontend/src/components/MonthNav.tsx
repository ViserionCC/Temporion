import { ChevronLeft, ChevronRight } from 'lucide-react';
import { MONTH_NAMES_DE } from '@azb/shared';
import { Button } from './ui/button';
import { Select } from './ui/select';

export function MonthNav({ year, month, onChange, onPrev, onNext, onToday, isCurrent }: {
  year: number;
  month: number;
  onChange: (year: number, month: number) => void;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  isCurrent: boolean;
}) {
  const years: number[] = [];
  const nowY = new Date().getFullYear();
  for (let y = Math.min(year, nowY - 10); y <= Math.max(year, nowY + 2); y++) years.push(y);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="secondary" size="icon" aria-label="Vorheriger Monat" onClick={onPrev}><ChevronLeft /></Button>
      <Select
        aria-label="Monat"
        className="w-36"
        value={String(month)}
        onValueChange={(v) => onChange(year, Number(v))}
        options={MONTH_NAMES_DE.map((n, i) => ({ value: String(i + 1), label: n }))}
      />
      <Select
        aria-label="Jahr"
        className="w-24"
        value={String(year)}
        onValueChange={(v) => onChange(Number(v), month)}
        options={years.map((y) => ({ value: String(y), label: String(y) }))}
      />
      <Button variant="secondary" size="icon" aria-label="Nächster Monat" onClick={onNext}><ChevronRight /></Button>
      {!isCurrent && <Button variant="ghost" onClick={onToday}>Heute</Button>}
    </div>
  );
}
