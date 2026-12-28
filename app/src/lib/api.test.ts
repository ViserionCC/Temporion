import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetApiState, api, ApiError, filenameFromDisposition, setUnauthorizedHandler } from './api';

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('api.ts', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    __resetApiState();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const headerOf = (call: number, name: string) =>
    (fetchMock.mock.calls[call][1]?.headers as Record<string, string> | undefined)?.[name];

  it('GET sendet kein CSRF-Token und holt keines', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ok: true }));
    await expect(api('/health')).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/health');
    expect(headerOf(0, 'X-CSRF-Token')).toBeUndefined();
    expect(fetchMock.mock.calls[0][1]?.credentials).toBe('same-origin');
  });

  it('holt vor dem ersten unsicheren Request das CSRF-Token und sendet es als Header', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { csrfToken: 'tok-1' }))
      .mockResolvedValueOnce(json(200, { saved: true }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await expect(api('/settings', { method: 'PUT', body: { theme: 'dark' } })).resolves.toEqual({ saved: true });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/csrf');
    expect(fetchMock.mock.calls[1][0]).toBe('/api/settings');
    expect(headerOf(1, 'X-CSRF-Token')).toBe('tok-1');
    expect(headerOf(1, 'Content-Type')).toBe('application/json');
    expect(fetchMock.mock.calls[1][1]?.body).toBe(JSON.stringify({ theme: 'dark' }));

    // Token wird wiederverwendet
    await expect(api('/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(headerOf(2, 'X-CSRF-Token')).toBe('tok-1');
  });

  it('holt bei 403 CSRF_INVALID einmal ein neues Token und wiederholt den Request', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { csrfToken: 'alt' }))
      .mockResolvedValueOnce(json(403, { error: { code: 'CSRF_INVALID', message: 'Sicherheitstoken ungültig.' } }))
      .mockResolvedValueOnce(json(200, { csrfToken: 'neu' }))
      .mockResolvedValueOnce(json(200, { ok: 1 }));

    await expect(api('/days/2026-03-02', { method: 'PUT', body: {} })).resolves.toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(headerOf(1, 'X-CSRF-Token')).toBe('alt');
    expect(fetchMock.mock.calls[2][0]).toBe('/api/auth/csrf');
    expect(headerOf(3, 'X-CSRF-Token')).toBe('neu');
  });

  it('wiederholt höchstens einmal und liefert dann einen ApiError', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { csrfToken: 'a' }))
      .mockResolvedValueOnce(json(403, { error: { code: 'CSRF_INVALID', message: 'ungültig' } }))
      .mockResolvedValueOnce(json(200, { csrfToken: 'b' }))
      .mockResolvedValueOnce(json(403, { error: { code: 'CSRF_INVALID', message: 'weiterhin ungültig' } }));

    const err = await api('/x', { method: 'POST' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('CSRF_INVALID');
    expect((err as ApiError).message).toBe('weiterhin ungültig');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('wiederholt bei 403 FORBIDDEN nicht', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { csrfToken: 'a' }))
      .mockResolvedValueOnce(json(403, { error: { code: 'FORBIDDEN', message: 'Keine Berechtigung.' } }));
    await expect(api('/admin/users/2', { method: 'DELETE' })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('wandelt Fehler in ApiError mit code/message/details und meldet 401', async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    fetchMock.mockResolvedValueOnce(json(400, { error: { code: 'VALIDATION_ERROR', message: 'Ungültig.', details: ['Intervall 1: falsch'] } }));
    const err = (await api('/days?from=x').catch((e: unknown) => e)) as ApiError;
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.detailMessages).toEqual(['Intervall 1: falsch']);
    expect(onUnauthorized).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(json(401, { error: { code: 'UNAUTHORIZED', message: 'Bitte anmelden.' } }));
    await expect(api('/dashboard')).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(json(401, { error: { code: 'UNAUTHORIZED', message: 'Bitte anmelden.' } }));
    await expect(api('/auth/me', { skipAuthRedirect: true })).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('sendet FormData ohne Content-Type (multipart) aber mit CSRF-Header', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { csrfToken: 't' }))
      .mockResolvedValueOnce(json(200, { days: [], warnings: [] }));
    const fd = new FormData();
    fd.append('file', new Blob(['x']), 'a.xlsx');
    await api('/import/preview', { method: 'POST', body: fd });
    expect(headerOf(1, 'X-CSRF-Token')).toBe('t');
    expect(headerOf(1, 'Content-Type')).toBeUndefined();
    expect(fetchMock.mock.calls[1][1]?.body).toBe(fd);
  });

  it('meldet Netzwerkfehler verständlich', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(api('/health')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('liest Dateinamen aus Content-Disposition', () => {
    expect(filenameFromDisposition('attachment; filename="Arbeitszeitaufzeichnung_2026-03.xlsx"', 'x')).toBe('Arbeitszeitaufzeichnung_2026-03.xlsx');
    expect(filenameFromDisposition("attachment; filename*=UTF-8''Arbeitszeitaufzeichnung_J%C3%A4nner.xlsx", 'x')).toBe('Arbeitszeitaufzeichnung_Jänner.xlsx');
    expect(filenameFromDisposition(null, 'fallback.xlsx')).toBe('fallback.xlsx');
    expect(filenameFromDisposition('attachment; filename="../../etc/passwd"', 'x')).toBe('.._.._etc_passwd');
  });
});
