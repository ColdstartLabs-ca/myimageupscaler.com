import { afterEach, describe, expect, it, vi } from 'vitest';
import { clientEnv } from '@shared/config/env';
import {
  hasNativeSessionHint,
  revokeBrowserNativeSession,
  setNativeSessionHint,
} from '@client/utils/native-session-bridge';

const NATIVE_HINT_KEY = `${clientEnv.CACHE_USER_KEY_PREFIX}_native_session`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('native browser session hint', () => {
  it('reads the readable flag the browser uses to ask /api/me', () => {
    vi.mocked(localStorage.getItem).mockImplementation(key =>
      key === NATIVE_HINT_KEY ? '1' : null
    );
    expect(hasNativeSessionHint()).toBe(true);
    vi.mocked(localStorage.getItem).mockReturnValue(null);
    expect(hasNativeSessionHint()).toBe(false);
  });

  it('keeps and clears the flag', () => {
    setNativeSessionHint(true);
    expect(localStorage.setItem).toHaveBeenCalledWith(NATIVE_HINT_KEY, '1');
    setNativeSessionHint(false);
    expect(localStorage.removeItem).toHaveBeenCalledWith(NATIVE_HINT_KEY);
  });

  it('clears the flag and revokes the session cookie on sign-out', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await revokeBrowserNativeSession();

    expect(localStorage.removeItem).toHaveBeenCalledWith(NATIVE_HINT_KEY);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/sign-out');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');
  });
});
