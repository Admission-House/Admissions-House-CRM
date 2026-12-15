import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';

const answer = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('api: a read that meets a busy server', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is asked again and passes when the server recovers', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(answer(503))
      .mockResolvedValueOnce(answer(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const result = api<{ ok: boolean }>('/leads');
    await vi.runAllTimersAsync();
    expect(await result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives up after two more tries', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementation(async () => answer(503));
    vi.stubGlobal('fetch', fetchMock);
    const result = api('/leads').catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('never repeats a save', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => answer(503));
    vi.stubGlobal('fetch', fetchMock);
    await expect(api('/leads', { method: 'POST', body: {} })).rejects.toMatchObject({
      status: 503,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not repeat the live-update check', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => answer(503));
    vi.stubGlobal('fetch', fetchMock);
    await expect(api('/realtime/pulse')).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
