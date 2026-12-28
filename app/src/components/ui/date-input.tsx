import { forwardRef, useEffect, useState, type InputHTMLAttributes, type KeyboardEvent } from 'react';
import { Popover } from 'radix-ui';
import { CalendarDays } from 'lucide-react';
import { addDays, formatDateDE, isValidISODate } from '@azb/shared';
import type { ISODate } from '@azb/shared';
import { normalizeDate } from '@/lib/time';
import { cn } from '@/lib/utils';
import { inputClass } from './input';
import { MiniCalendar } from './mini-calendar';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  /** ISO-Datum (YYYY-MM-DD) oder null */
  value: ISODate | null;
  onChange: (value: ISODate | null) => void;
  /** Kalender-Popover anzeigen */
  withPicker?: boolean;
  allowEmpty?: boolean;
};

/**
 * Datumseingabe im Format TT.MM.JJJJ, intern ISO. Pfeil ↑/↓ verschiebt um einen Tag.
 * Kurzformen: "1.2." (aktuelles Jahr), "1.2.26", "01022026".
 */
export const DateInput = forwardRef<HTMLInputElement, Props>(
  ({ value, onChange, withPicker = true, allowEmpty = false, className, onBlur, onKeyDown, disabled, ...props }, ref) => {
    const shown = value && isValidISODate(value) ? formatDateDE(value) : '';
    const [text, setText] = useState(shown);
    const [invalid, setInvalid] = useState(false);
    const [open, setOpen] = useState(false);
    useEffect(() => {
      setText(shown);
      setInvalid(false);
    }, [shown]);

    const commit = () => {
      if (!text.trim()) {
        if (allowEmpty) {
          setInvalid(false);
          if (value !== null) onChange(null);
        } else {
          setText(shown);
        }
        return;
      }
      const iso = normalizeDate(text);
      if (!iso) {
        setInvalid(true);
        return;
      }
      setInvalid(false);
      setText(formatDateDE(iso));
      if (iso !== value) onChange(iso);
    };

    const handleKey = (e: KeyboardEvent<HTMLInputElement>) => {
      onKeyDown?.(e);
      if (e.defaultPrevented) return;
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && value) {
        e.preventDefault();
        onChange(addDays(value, e.key === 'ArrowUp' ? 1 : -1));
      } else if (e.key === 'Enter') {
        commit();
      }
    };

    return (
      <div className={cn('relative flex w-full max-w-[11rem] items-center', className)}>
        <input
          ref={ref}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder="TT.MM.JJJJ"
          maxLength={10}
          spellCheck={false}
          value={text}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          className={cn(inputClass, 'tabular-nums', withPicker && 'pr-9')}
          onChange={(e) => {
            const raw = e.target.value.replace(/[^\d.\-]/g, '');
            setText(raw);
            if (/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(raw)) {
              const iso = normalizeDate(raw);
              if (iso) {
                setInvalid(false);
                if (iso !== value) onChange(iso);
              }
            }
          }}
          onBlur={(e) => {
            commit();
            onBlur?.(e);
          }}
          onKeyDown={handleKey}
          {...props}
        />
        {withPicker && (
          <Popover.Root open={open} onOpenChange={setOpen}>
            <Popover.Trigger asChild>
              <button
                type="button"
                disabled={disabled}
                className="absolute right-1 flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                aria-label="Kalender öffnen"
              >
                <CalendarDays className="size-4" />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={6}
                className="z-50 rounded-lg border border-border bg-surface-raised p-3 shadow-pop focus:outline-none"
              >
                <MiniCalendar
                  value={value}
                  onSelect={(d) => {
                    onChange(d);
                    setOpen(false);
                  }}
                />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
      </div>
    );
  },
);
DateInput.displayName = 'DateInput';
