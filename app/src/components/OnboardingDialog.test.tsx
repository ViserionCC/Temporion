import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithRouter } from '@/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_SETTINGS } from '@azb/shared';
import { OnboardingDialog } from './OnboardingDialog';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/lib/api')>();
  return { ...mod, api: apiMock };
});
vi.mock('@/providers/AuthProvider', () => ({ useAuth: () => ({ user: { id: 1, role: 'user' }, setUser: vi.fn() }) }));

async function renderDialog(settings: Record<string, unknown>) {
  apiMock.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
    if (path === '/settings' && opts?.method === 'PUT') return { ...settings, ...(opts.body as object) };
    if (path === '/settings') return settings;
    if (path === '/branding') return { accentColor: null, appName: 'Temporion', hasLogo: false, logoVersion: 0 };
    return {};
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithRouter(
    <QueryClientProvider client={qc}>
      <OnboardingDialog />
    </QueryClientProvider>,
  );
}

describe('Einrichtungsassistent', () => {
  beforeEach(() => apiMock.mockReset());

  it('erscheint nicht, wenn die Einrichtung erledigt ist', async () => {
    await renderDialog({ ...DEFAULT_SETTINGS, onboardingDone: true });
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/settings'));
    expect(screen.queryByText(/Willkommen/)).toBeNull();
  });

  it('führt durch die Schritte und speichert Eingaben samt onboardingDone', async () => {
    const user = userEvent.setup();
    await renderDialog({ ...DEFAULT_SETTINGS, onboardingDone: false });
    expect(await screen.findByText('Willkommen bei Temporion')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.type(screen.getByLabelText(/Name für den Export/), 'Max Muster');
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.click(screen.getByRole('button', { name: /40 h/ }));
    await user.click(screen.getByRole('button', { name: 'Weiter' }));
    await user.click(screen.getByRole('button', { name: /Fertig/ }));
    await waitFor(() => {
      const put = apiMock.mock.calls.find((c) => c[0] === '/settings' && c[1]?.method === 'PUT');
      expect(put?.[1].body).toMatchObject({ onboardingDone: true, employeeName: 'Max Muster', weeklyTargetMinutes: { 1: 480, 5: 480, 6: 0 } });
    });
  });

  it('Überspringen setzt nur onboardingDone', async () => {
    const user = userEvent.setup();
    await renderDialog({ ...DEFAULT_SETTINGS, onboardingDone: false });
    await user.click(await screen.findByRole('button', { name: 'Überspringen' }));
    await waitFor(() => {
      const put = apiMock.mock.calls.find((c) => c[0] === '/settings' && c[1]?.method === 'PUT');
      expect(put?.[1].body).toEqual({ onboardingDone: true });
    });
  });
});
