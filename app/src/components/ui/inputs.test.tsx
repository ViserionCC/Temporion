import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TimeInput } from './time-input';
import { DateInput } from './date-input';
import { normalizeDate, normalizeTime, parseDuration } from '@/lib/time';

describe('normalizeTime', () => {
  it.each([
    ['8', '08:00'], ['830', '08:30'], ['0830', '08:30'], ['8:30', '08:30'], ['8.30', '08:30'],
    ['17,45', '17:45'], ['24:00', '24:00'], ['23:59', '23:59'], ['', ''],
  ])('%s → %s', (input, expected) => {
    expect(normalizeTime(input)).toBe(expected);
  });
  it.each(['25:00', '12:60', '24:01', 'abc', '12345'])('%s ist ungültig', (input) => {
    expect(normalizeTime(input)).toBeNull();
  });
});

describe('normalizeDate / parseDuration', () => {
  it('liest deutsche Datumsformate', () => {
    expect(normalizeDate('27.03.2026')).toBe('2026-03-27');
    expect(normalizeDate('1.2.2026')).toBe('2026-02-01');
    expect(normalizeDate('1.2.26')).toBe('2026-02-01');
    expect(normalizeDate('01022026')).toBe('2026-02-01');
    expect(normalizeDate('5.6.', 2025)).toBe('2025-06-05');
    expect(normalizeDate('31.02.2026')).toBeNull();
    expect(normalizeDate('foo')).toBeNull();
  });
  it('liest Dauern', () => {
    expect(parseDuration('7:42')).toBe(462);
    expect(parseDuration('8')).toBe(480);
    expect(parseDuration('7,5')).toBe(450);
    expect(parseDuration('-1:30', { allowNegative: true })).toBe(-90);
    expect(parseDuration('-1:30')).toBeNull();
    expect(parseDuration('1:75')).toBeNull();
  });
});

function TimeHarness({ onValue }: { onValue: (v: string) => void }) {
  const [v, setV] = useState('');
  return <TimeInput aria-label="Beginn" value={v} onChange={(x) => { setV(x); onValue(x); }} />;
}

describe('TimeInput', () => {
  it('normalisiert Kurzeingaben beim Verlassen', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<TimeHarness onValue={onValue} />);
    const input = screen.getByLabelText('Beginn');
    await user.type(input, '745');
    await user.tab();
    expect(input).toHaveValue('07:45');
    expect(onValue).toHaveBeenLastCalledWith('07:45');
  });

  it('übernimmt vollständige Eingaben sofort und filtert ungültige Zeichen', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<TimeHarness onValue={onValue} />);
    const input = screen.getByLabelText('Beginn');
    await user.type(input, '1a2:3x0');
    expect(input).toHaveValue('12:30');
    expect(onValue).toHaveBeenLastCalledWith('12:30');
  });

  it('markiert ungültige Uhrzeiten', async () => {
    const user = userEvent.setup();
    render(<TimeHarness onValue={() => {}} />);
    const input = screen.getByLabelText('Beginn');
    await user.type(input, '25:61');
    await user.tab();
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });

  it('Pfeiltasten verändern die Zeit', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<TimeHarness onValue={onValue} />);
    const input = screen.getByLabelText('Beginn');
    await user.type(input, '08:00');
    await user.keyboard('{ArrowUp}');
    expect(input).toHaveValue('08:05');
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(input).toHaveValue('07:05');
  });
});

function DateHarness({ onValue, initial = null }: { onValue: (v: string | null) => void; initial?: string | null }) {
  const [v, setV] = useState<string | null>(initial);
  return <DateInput aria-label="Datum" value={v} onChange={(x) => { setV(x); onValue(x); }} />;
}

describe('DateInput', () => {
  it('zeigt TT.MM.JJJJ und liefert intern ISO', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<DateHarness onValue={onValue} initial="2026-03-27" />);
    const input = screen.getByLabelText('Datum');
    expect(input).toHaveValue('27.03.2026');
    await user.clear(input);
    await user.type(input, '1.4.2026');
    await user.tab();
    expect(onValue).toHaveBeenLastCalledWith('2026-04-01');
    expect(input).toHaveValue('01.04.2026');
  });

  it('meldet ungültige Datumswerte, ohne den Wert zu ändern', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<DateHarness onValue={onValue} initial="2026-03-27" />);
    const input = screen.getByLabelText('Datum');
    await user.clear(input);
    await user.type(input, '32.13.2026');
    await user.tab();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(onValue).not.toHaveBeenCalled();
  });

  it('Pfeiltasten verschieben um einen Tag', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<DateHarness onValue={onValue} initial="2026-02-28" />);
    await user.click(screen.getByLabelText('Datum'));
    await user.keyboard('{ArrowUp}');
    expect(onValue).toHaveBeenLastCalledWith('2026-03-01');
  });
});
