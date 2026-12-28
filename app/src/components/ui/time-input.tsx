import { forwardRef, useEffect, useState, type InputHTMLAttributes, type KeyboardEvent } from 'react';
import { normalizeTime, shiftTime } from '@/lib/time';
import { cn } from '@/lib/utils';
import { inputClass } from './input';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  value: string;
  /** Liefert den normalisierten Wert ("HH:MM"), '' (leer) oder den Rohwert bei ungültiger Eingabe */
  onChange: (value: string) => void;
  invalid?: boolean;
};

/**
 * Uhrzeit-Eingabe HH:MM (24 h) mit Tastatureingabe.
 * Kurzformen beim Verlassen: "8" → 08:00, "830" → 08:30. Pfeil ↑/↓: ±5 Min., mit Umschalt: ±1 Std.
 */
export const TimeInput = forwardRef<HTMLInputElement, Props>(
  ({ value, onChange, invalid, className, onBlur, onKeyDown, ...props }, ref) => {
    const [text, setText] = useState(value);
    useEffect(() => setText(value), [value]);

    const commit = (raw: string) => {
      const norm = normalizeTime(raw);
      const next = norm === null ? raw.trim() : norm;
      setText(next);
      if (next !== value) onChange(next);
    };

    const handleKey = (e: KeyboardEvent<HTMLInputElement>) => {
      onKeyDown?.(e);
      if (e.defaultPrevented) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const step = (e.shiftKey ? 60 : 5) * (e.key === 'ArrowUp' ? 1 : -1);
        const base = normalizeTime(text) || '';
        const next = shiftTime(base, base ? step : 0);
        setText(next);
        onChange(next);
      } else if (e.key === 'Enter') {
        commit(text);
      }
    };

    const isInvalid = invalid || (text !== '' && normalizeTime(text) === null);

    return (
      <input
        ref={ref}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="HH:MM"
        maxLength={5}
        spellCheck={false}
        value={text}
        aria-invalid={isInvalid || undefined}
        className={cn(inputClass, 'w-[5.5rem] text-center font-medium tabular-nums', className)}
        onChange={(e) => {
          const raw = e.target.value.replace(/[^\d:.,]/g, '').slice(0, 5);
          setText(raw);
          // Vollständige Eingaben sofort übernehmen (Live-Berechnung)
          if (/^\d{1,2}[:.,]\d{2}$/.test(raw) || /^\d{4}$/.test(raw)) {
            const norm = normalizeTime(raw);
            if (norm) onChange(norm);
          } else if (raw === '') {
            onChange('');
          }
        }}
        onBlur={(e) => {
          commit(text);
          onBlur?.(e);
        }}
        onKeyDown={handleKey}
        {...props}
      />
    );
  },
);
TimeInput.displayName = 'TimeInput';
