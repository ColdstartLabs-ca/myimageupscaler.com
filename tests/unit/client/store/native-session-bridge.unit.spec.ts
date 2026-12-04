import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientEnv } from '@shared/config/env';
import { bridgeBrowserSession, signOutOfBrowserSession } from '@client/utils/native-session-bridge';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  clientEnv.ENABLE_NATIVE_SESSION_BRIDGE = 'true';
});

afterEach(async () => {
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
  await signOutOfBrowserSession(async () => {});
  clientEnv.ENABLE_NATIVE_SESSION_BRIDGE = 'false';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe('native browser session bridge', () => {
  it('keeps legacy authentication independent when bridging is disabled', async () => {
    clientEnv.ENABLE_NATIVE_SESSION_BRIDGE = 'false';
    const legacySignOut = vi.fn().mockResolvedValue('legacy response');
    bridgeBrowserSession('source-token');
    await expect(signOutOfBrowserSession(legacySignOut)).resolves.toBe('legacy response');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('deduplicates an exchange and drains it before native and legacy sign-out', async () => {
    let finishExchange!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>(resolve => (finishExchange = resolve))
    );
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    const legacySignOut = vi.fn().mockResolvedValue('legacy response');
    bridgeBrowserSession('source-token');
    bridgeBrowserSession('source-token');
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ authorization: 'Bearer source-token' });

    const signedOut = signOutOfBrowserSession(legacySignOut);
    bridgeBrowserSession('refreshed-token');
    expect(legacySignOut).not.toHaveBeenCalled();
    finishExchange(new Response(null, { status: 204 }));
    await expect(signedOut).resolves.toBe('legacy response');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/auth/bridge',
      '/api/auth/sign-out',
    ]);
    expect(fetchMock.mock.invocationCallOrder[1]).toBeLessThan(
      legacySignOut.mock.invocationCallOrder[0]
    );
  });

  it('spends the refresh token once when an expired access token cannot bridge', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    bridgeBrowserSession('expired-token', 'refresh-token-value');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/auth/bridge',
      '/api/auth/legacy-exchange',
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      refreshToken: 'refresh-token-value',
    });
  });

  it('does not exchange a refresh token when the bridge succeeds or no token exists', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    bridgeBrowserSession('live-token', 'refresh-token-value');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
    bridgeBrowserSession('expired-token');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/auth/bridge',
      '/api/auth/bridge',
    ]);
  });
});
