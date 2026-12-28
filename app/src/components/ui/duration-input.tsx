import { forwardRef, useEffect, useState, type InputHTMLAttributes } from 'react';
import { formatMinutes } from '@azb/shared';
import { parseDuration } from '@/lib/time';
import { cn } from '@/lib/utils';
import { inputClass } from './input';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  /** Minuten (null = leer) */
  value: number | null;
  onChange: (minutes: number | null) => void;
  allowNegative?: boolean;
  allowEmpty?: boolean;
};

function display(v: number | null, allowNegative: boolean): string {
  if (v === null) return '';
  return allowNegative ? formatMinutes(v, { sign: true }).replace('−', '-') : formatMinutes(v);
}

/** Dauer-Eingabe im Format H:MM (z. B. 7:42). Ganze Zahlen/Dezimalzahlen werden als Stunden gelesen. */
export const DurationInput = forwardRef<HTMLInputElement, Props>(
  ({ value, onChange, allowNegative = false, allowEmpty = false, className, onBlur, ...props }, ref) => {
    const [text, setText] = useState(display(value, allowNegative));
    const [invalid, setInvalid] = useState(false);
    useEffect(() => {
      setText(display(value, allowNegative));
      setInvalid(false);
    }, [value, allowNegative]);

    const commit = () => {
      if (!text.trim()) {
        if (allowEmpty) {
          setInvalid(false);
          if (value !== null) onChange(null);
        } else {
          setText(display(value, allowNegative));
        }
        return;
      }
      const min = parseDuration(text, { allowNegative });
      if (min === null) {
        setInvalid(true);
        return;
      }
      setInvalid(false);
      setText(display(min, allowNegative));
      if (min !== value) onChange(min);
    };

    return (
      <input
        ref={ref}
        type="text"
        inputMode="text"
        autoComplete="off"
        placeholder={allowNegative ? '±H:MM' : 'H:MM'}
        spellCheck={false}
        value={text}
        aria-invalid={invalid || undefined}
        className={cn(inputClass, 'w-24 text-right font-medium tabular-nums', className)}
        onChange={(e) => {
          setText(e.target.value);
          const min = parseDuration(e.target.value, { allowNegative });
          if (min !== null && /^[+\-−]?\d{1,4}:\d{2}$/.test(e.target.value.trim())) {
            setInvalid(false);
            onChange(min);
          }
        }}
        onBlur={(e) => {
          commit();
          onBlur?.(e);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
        {...props}
      />
    );
  },
);
DurationInput.displayName = 'DurationInput';
