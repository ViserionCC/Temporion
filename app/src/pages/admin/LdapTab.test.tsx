import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LdapConfigView } from '@azb/shared';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LdapForm } from './LdapTab';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/lib/api')>();
  return { ...mod, api: apiMock };
});

const view: LdapConfigView = {
  enabled: true, host: 'dc01.firma.local', port: 636, security: 'ldaps', rejectUnauthorized: true, caCert: '',
  baseDn: 'DC=firma,DC=local', bindDn: 'CN=svc,DC=firma,DC=local',
  userFilter: '(&(objectClass=user)(sAMAccountName={{username}}))', usernameAttribute: 'sAMAccountName',
  emailAttribute: 'mail', groupFilter: '', timeoutMs: 5000, hasBindPassword: true, updatedAt: '2026-12-01T10:00:00Z',
};

function renderForm() {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}><TooltipProvider><LdapForm kind="ad" view={view} /></TooltipProvider></QueryClientProvider>,
  );
}

describe('LDAP/AD-Formular – Bind-Passwort', () => {
  beforeEach(() => {
    apiMock.mockReset();
    apiMock.mockResolvedValue(view);
  });

  it('leeres Passwortfeld wird weggelassen (= unverändert)', async () => {
    const user = userEvent.setup();
    renderForm();
    expect(screen.getByText('gespeichert')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Speichern/ }));
    const [path, opts] = apiMock.mock.calls[0];
    expect(path).toBe('/admin/ldap/ad');
    expect(opts.method).toBe('PUT');
    expect('bindPassword' in opts.body).toBe(false);
  });

  it('neues Passwort wird gesendet, Löschen nur über die explizite Option', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.type(screen.getByLabelText('Bind-Passwort'), 'geheim');
    await user.click(screen.getByRole('button', { name: /Speichern/ }));
    expect(apiMock.mock.calls[0][1].body.bindPassword).toBe('geheim');

    await user.click(screen.getByLabelText('Gespeichertes Passwort löschen'));
    await user.click(screen.getByRole('button', { name: /Speichern/ }));
    expect(apiMock.mock.calls[1][1].body.bindPassword).toBe('');
  });
});
