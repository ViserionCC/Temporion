import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithRouter } from '@/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_SETTINGS } from '@azb/shared';
import type { DaySummary } from '@azb/shared';
import { TooltipProvider } from '@/components/ui/tooltip';
import { EntryForm } from './EntryPage';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/lib/api')>();
  return { ...mod, api: apiMock };
});

async function wrap(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithRouter(
    <QueryClientProvider client={qc}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  );
}

const MONDAY = '2026-03-02'; // Soll laut Standard: 9:00

const value = (id: string) => screen.getByTestId(id).textContent;

describe('Eingabemaske – Live-Berechnung', () => {
  beforeEach(() => apiMock.mockReset());

  it('berechnet Anwesenheit, Pause, Netto und Differenz während der Eingabe', async () => {
    const user = userEvent.setup();
    await wrap(<EntryForm date={MONDAY} today="2026-03-10" settings={DEFAULT_SETTINGS} summary={null} />);

    expect(value('calc-target')).toBe('9:00');
    expect(value('calc-net')).toBe('0:00');

    await user.type(screen.getByLabelText('Intervall 1 Beginn'), '08:00');
    await user.type(screen.getByLabelText('Intervall 1 Ende'), '12:00');
    expect(value('calc-net')).toBe('4:00');
    expect(value('calc-diff')).toBe('−5:00');
    expect(value('calc-over-under')).toContain('Minusstunden');

    await user.click(screen.getByRole('button', { name: /Intervall hinzufügen/ }));
    await user.type(screen.getByLabelText('Intervall 2 Beginn'), '1300');
    await user.type(screen.getByLabelText('Intervall 2 Ende'), '18:30');

    expect(value('calc-presence')).toBe('10:30');
    expect(value('calc-break')).toBe('1:00');
    expect(value('calc-net')).toBe('9:30');
    expect(value('calc-actual')).toBe('9:30');
    expect(value('calc-diff')).toBe('+0:30');
    expect(value('calc-over-under')).toContain('Überstunden');
  });

  it('übernimmt Standardzeiten des Wochentags', async () => {
    const user = userEvent.setup();
    await wrap(<EntryForm date={MONDAY} today="2026-03-10" settings={DEFAULT_SETTINGS} summary={null} />);
    await user.click(screen.getByRole('button', { name: /Standardzeiten übernehmen/ }));
    expect(screen.getByLabelText('Intervall 1 Beginn')).toHaveValue('08:00');
    expect(screen.getByLabelText('Intervall 2 Ende')).toHaveValue('18:00');
    expect(value('calc-net')).toBe('9:00');
    expect(value('calc-diff')).toBe('0:00');
  });

  it('berücksichtigt pauschale Pausen und zeigt den Mitternachtshinweis', async () => {
    const user = userEvent.setup();
    await wrap(<EntryForm date={MONDAY} today="2026-03-10" settings={DEFAULT_SETTINGS} summary={null} />);
    await user.type(screen.getByLabelText('Intervall 1 Beginn'), '22:00');
    await user.type(screen.getByLabelText('Intervall 1 Ende'), '06:00');
    expect(value('calc-net')).toBe('8:00');
    expect(screen.getByText(/reicht über Mitternacht/)).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Dauer' }));
    // Standard-Pause aus den Einstellungen (30 Min.)
    expect(screen.getByLabelText('Pausendauer')).toHaveValue(30);
    expect(value('calc-net')).toBe('7:30');
    expect(value('calc-break')).toBe('0:30');
  });

  it('meldet bei Urlaub ohne Arbeitszeit keinen Pausenfehler im Modus „Dauer“', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValue({});
    await wrap(<EntryForm date={MONDAY} today="2026-03-10" settings={DEFAULT_SETTINGS} summary={null} />);
    await user.click(screen.getByRole('radio', { name: 'Dauer' }));
    expect(screen.getByLabelText('Pausendauer')).toHaveValue(30);
    await user.type(screen.getByLabelText('Bemerkung'), 'Notiz');
    expect(screen.queryByText(/Pausendauer ist länger/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Speichern/ }));
    expect(apiMock).toHaveBeenCalledWith(`/days/${MONDAY}`, expect.objectContaining({
      body: expect.objectContaining({ intervals: [], breakMode: 'duration', breakMinutes: 0 }),
    }));
  });

  it('Arztbesuch gleicht die fehlende Zeit aus; reine Bemerkung zeigt einen Hinweis', async () => {
    const user = userEvent.setup();
    await wrap(<EntryForm date={MONDAY} today="2026-03-10" settings={DEFAULT_SETTINGS} summary={{
      date: MONDAY, weekday: 1, publicHoliday: null, status: 'recorded',
      calc: { presenceMinutes: 0, intervalMinutes: 0, breakMinutes: 0, netMinutes: 0, creditedMinutes: 0, actualMinutes: 0, targetMinutes: 540, diffMinutes: 0, overtimeMinutes: 0, undertimeMinutes: 0, crossesMidnight: false },
      record: {
        date: MONDAY, updatedAt: '2026-03-02T18:00:00Z', intervals: [{ start: '08:00', end: '12:00' }],
        breakMode: 'none', breaks: [], breakMinutes: 0, note: '', absence: { type: 'doctor', creditedMinutes: null, note: '' },
      },
    }} />);
    expect(value('calc-credit')).toBe('5:00');
    expect(value('calc-diff')).toBe('0:00');
    expect(screen.queryByText(/Bemerkung allein/)).not.toBeInTheDocument();
    cleanup();

    await wrap(<EntryForm date={MONDAY} today="2026-03-10" settings={DEFAULT_SETTINGS} summary={null} />);
    await user.type(screen.getByLabelText('Bemerkung'), 'Arzt');
    expect(screen.getByText(/Bemerkung allein/)).toBeInTheDocument();
  });

  it('zeigt Validierungsfehler live an', async () => {
    const user = userEvent.setup();
    await wrap(<EntryForm date={MONDAY} today="2026-03-10" settings={DEFAULT_SETTINGS} summary={null} />);
    await user.type(screen.getByLabelText('Intervall 1 Beginn'), '08:00');
    await user.type(screen.getByLabelText('Intervall 1 Ende'), '08:00');
    const list = await screen.findByTestId('validation-errors');
    expect(within(list).getByText(/Beginn und Ende dürfen nicht gleich sein/)).toBeInTheDocument();
  });

  it('lädt vorhandene Daten und speichert per PUT /days/:date', async () => {
    const user = userEvent.setup();
    const summary: DaySummary = {
      date: MONDAY,
      weekday: 1,
      publicHoliday: null,
      status: 'recorded',
      calc: { presenceMinutes: 0, intervalMinutes: 0, breakMinutes: 0, netMinutes: 0, creditedMinutes: 0, actualMinutes: 0, targetMinutes: 540, diffMinutes: 0, overtimeMinutes: 0, undertimeMinutes: 0, crossesMidnight: false },
      record: {
        date: MONDAY, updatedAt: '2026-03-02T18:00:00Z', intervals: [{ start: '07:30', end: '16:30' }],
        breakMode: 'none', breaks: [], breakMinutes: 0, note: 'Büro', absence: null,
      },
    };
    apiMock.mockResolvedValue({ ...summary });
    await wrap(<EntryForm date={MONDAY} today="2026-03-10" settings={DEFAULT_SETTINGS} summary={summary} />);
    expect(screen.getByLabelText('Intervall 1 Beginn')).toHaveValue('07:30');
    expect(screen.getByLabelText('Bemerkung')).toHaveValue('Büro');
    expect(value('calc-net')).toBe('9:00');

    const end = screen.getByLabelText('Intervall 1 Ende');
    await user.clear(end);
    await user.type(end, '17:00');
    await user.click(screen.getByRole('button', { name: /Speichern/ }));

    expect(apiMock).toHaveBeenCalledWith(`/days/${MONDAY}`, {
      method: 'PUT',
      body: { intervals: [{ start: '07:30', end: '17:00' }], breakMode: 'none', breaks: [], breakMinutes: 0, note: 'Büro', absence: null },
    });
  });
});
