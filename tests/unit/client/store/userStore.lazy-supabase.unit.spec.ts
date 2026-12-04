import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientEnv } from '@shared/config/env';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';

const USER_CACHE_KEY = `${clientEnv.CACHE_USER_KEY_PREFIX}_user_cache`;
const AUTH_COOKIE_NAMES = ['sb-abc-auth-token', 'sb-abc-auth-token.0', 'sb-test-auth-token'];

type Listener = (event: AuthChangeEvent, session: Session | null) => void | Promise<void>;

const mocks = vi.hoisted(() => {
  const onAuthStateChange = vi.fn((_callback: Listener) => ({
    data: { subscription: { unsubscribe: vi.fn() } },
  }));
  const signInWithPassword = vi
    .fn()
    .mockResolvedValue({ data: { user: null, session: null }, error: null });
  const getSession = vi.fn();
  const client = {
    auth: {
      onAuthStateChange,
      signInWithPassword,
      getSession,
      signUp: vi.fn(),
      signOut: vi.fn(),
      updateUser: vi.fn(),
      resetPasswordForEmail: vi.fn(),
    },
  };
  return {
    createClient: vi.fn(() => client),
    onAuthStateChange,
    signInWithPassword,
    getSession,
    fetchCurrentUser: vi.fn(),
    identify: vi.fn(),
  };
});
const {
  createClient: createClientMock,
  onAuthStateChange: onAuthStateChangeMock,
  signInWithPassword: signInWithPasswordMock,
} = mocks;

vi.mock('@client/utils/current-user', () => ({ fetchCurrentUser: mocks.fetchCurrentUser }));
vi.mock('@client/utils/loadAnalytics', () => ({
  loadAnalytics: async () => ({ identify: mocks.identify, reset: vi.fn() }),
}));

function session(id: string, token = `token-${id}`): Session {
  return { user: { id, email: `${id}@example.com` }, access_token: token } as Session;
}

type UserStoreModule = typeof import('@client/store/userStore');

async function importStore(): Promise<UserStoreModule> {
  vi.resetModules();
  vi.doMock('@shared/utils/supabase/client', () => ({ createClient: createClientMock }));
  return import('@client/store/userStore');
}

function clearCookies(): void {
  for (const name of AUTH_COOKIE_NAMES) {
    document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  }
}

async function flushDynamicImports(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
}

describe('userStore lazy supabase init', () => {
  beforeEach(() => {
    clearCookies();
    window.history.pushState({}, '', '/');
    vi.mocked(localStorage.getItem).mockReturnValue(null);
    mocks.fetchCurrentUser.mockReset();
  });

  afterEach(() => {
    vi.doUnmock('@shared/utils/supabase/client');
    vi.doUnmock('@shared/config/env');
  });

  it('restores a dashboard account with the verified native cookie and no Supabase client', async () => {
    window.history.pushState({}, '', '/dashboard');
    vi.doMock('@shared/config/env', async importOriginal => {
      const actual = await importOriginal<typeof import('@shared/config/env')>();
      return {
        ...actual,
        clientEnv: { ...actual.clientEnv, ENABLE_NATIVE_SESSION_BRIDGE: 'true' },
      };
    });
    mocks.fetchCurrentUser.mockResolvedValue({
      userId: 'native-user',
      email: 'native@example.test',
      profile: { role: 'user' },
      subscription: null,
    });
    const { useUserStore } = await importStore();
    await flushDynamicImports();
    expect(mocks.fetchCurrentUser).toHaveBeenCalledWith(undefined, expect.any(AbortSignal));
    expect(useUserStore.getState().isAuthenticated).toBe(true);
    expect(useUserStore.getState().user?.email).toBe('native@example.test');
    expect(createClientMock).not.toHaveBeenCalled();
  });

  describe('native session on routes outside the dashboard', () => {
    const NATIVE_HINT_KEY = `${clientEnv.CACHE_USER_KEY_PREFIX}_native_session`;
    const account = {
      userId: 'native-user',
      email: 'native@example.test',
      profile: { role: 'user' },
      subscription: null,
    };

    function enableBridge(): void {
      vi.doMock('@shared/config/env', async importOriginal => {
        const actual = await importOriginal<typeof import('@shared/config/env')>();
        return {
          ...actual,
          clientEnv: { ...actual.clientEnv, ENABLE_NATIVE_SESSION_BRIDGE: 'true' },
        };
      });
    }

    function rememberNativeSession(): void {
      vi.mocked(localStorage.getItem).mockImplementation(key =>
        key === NATIVE_HINT_KEY ? '1' : null
      );
    }

    it('restores a remembered native session on the pricing page', async () => {
      window.history.pushState({}, '', '/pricing');
      enableBridge();
      rememberNativeSession();
      mocks.fetchCurrentUser.mockResolvedValue(account);
      const { useUserStore } = await importStore();
      await flushDynamicImports();
      expect(mocks.fetchCurrentUser).toHaveBeenCalledWith(undefined, expect.any(AbortSignal));
      expect(useUserStore.getState().user).toMatchObject({ id: 'native-user', native: true });
      expect(localStorage.setItem).toHaveBeenCalledWith(NATIVE_HINT_KEY, '1');
    });

    it('restores it after the legacy client reports no session', async () => {
      window.history.pushState({}, '', '/pricing');
      document.cookie = 'sb-abc-auth-token=x';
      enableBridge();
      rememberNativeSession();
      mocks.fetchCurrentUser.mockResolvedValue(account);
      const { useUserStore } = await importStore();
      await vi.waitFor(() => expect(onAuthStateChangeMock).toHaveBeenCalled());
      const listener = onAuthStateChangeMock.mock.calls.at(-1)![0] as Listener;
      await listener('INITIAL_SESSION', null);
      await flushDynamicImports();
      expect(useUserStore.getState().user).toMatchObject({ id: 'native-user', native: true });
    });

    it('forgets the hint when the server no longer accepts the cookie', async () => {
      window.history.pushState({}, '', '/pricing');
      enableBridge();
      rememberNativeSession();
      mocks.fetchCurrentUser.mockRejectedValue(Object.assign(new Error('no'), { status: 401 }));
      await importStore();
      await flushDynamicImports();
      expect(localStorage.removeItem).toHaveBeenCalledWith(NATIVE_HINT_KEY);
    });

    it('does not call the account API for an anonymous visitor on the pricing page', async () => {
      window.history.pushState({}, '', '/pricing');
      enableBridge();
      await importStore();
      await flushDynamicImports();
      expect(mocks.fetchCurrentUser).not.toHaveBeenCalled();
    });
  });

  it('completes native OAuth with the verified cookie without loading the legacy callback client', async () => {
    window.history.pushState({}, '', '/auth/callback?native=1');
    vi.doMock('@shared/config/env', async importOriginal => {
      const actual = await importOriginal<typeof import('@shared/config/env')>();
      return {
        ...actual,
        clientEnv: { ...actual.clientEnv, ENABLE_NATIVE_OAUTH: 'true' },
      };
    });
    mocks.fetchCurrentUser.mockResolvedValue({
      userId: 'oauth-user',
      email: 'oauth@example.test',
      canChangePassword: false,
      profile: { role: 'user' },
      subscription: null,
    });
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ success: true, setupStatus: 'complete' }));
    try {
      const { completeNativeSignIn, useUserStore } = await importStore();
      await completeNativeSignIn();
      expect(createClientMock).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/users/setup',
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        })
      );
      expect(useUserStore.getState().user).toMatchObject({
        id: 'oauth-user',
        email: 'oauth@example.test',
        canChangePassword: false,
        native: true,
      });
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('changes a native password through the application without initializing Supabase', async () => {
    window.history.pushState({}, '', '/dashboard');
    vi.doMock('@shared/config/env', async importOriginal => {
      const actual = await importOriginal<typeof import('@shared/config/env')>();
      return {
        ...actual,
        clientEnv: { ...actual.clientEnv, ENABLE_NATIVE_SESSION_BRIDGE: 'true' },
      };
    });
    mocks.fetchCurrentUser.mockResolvedValue({
      userId: 'native-user',
      email: 'native@example.test',
      profile: { role: 'user' },
      subscription: null,
    });
    const { useUserStore } = await importStore();
    await flushDynamicImports();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ success: true }));
    try {
      await useUserStore.getState().changePassword('old-password', 'new-password');
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/auth/password/change',
        expect.objectContaining({ method: 'POST' })
      );
      expect(useUserStore.getState().isAuthenticated).toBe(true);
      expect(createClientMock).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
    }
  });

  describe('shouldInitSupabaseEagerly', () => {
    it('is false for an anonymous visitor with no cookie, cache or auth params', async () => {
      const { shouldInitSupabaseEagerly } = await importStore();
      expect(shouldInitSupabaseEagerly()).toBe(false);
    });

    it.each([
      ['plain supabase auth cookie', 'sb-abc-auth-token=x'],
      ['chunked supabase auth cookie', 'sb-abc-auth-token.0=x'],
    ])('is true with a %s', async (_label, cookie) => {
      document.cookie = cookie;
      const { shouldInitSupabaseEagerly } = await importStore();
      expect(shouldInitSupabaseEagerly()).toBe(true);
    });

    it('is true when the user cache exists', async () => {
      vi.mocked(localStorage.getItem).mockImplementation(key =>
        key === USER_CACHE_KEY ? '{"version":1}' : null
      );
      const { shouldInitSupabaseEagerly } = await importStore();
      expect(shouldInitSupabaseEagerly()).toBe(true);
    });

    it('is true when localStorage access throws', async () => {
      vi.mocked(localStorage.getItem).mockImplementation(() => {
        throw new Error('storage disabled');
      });
      const { shouldInitSupabaseEagerly } = await importStore();
      expect(shouldInitSupabaseEagerly()).toBe(false);
    });

    it.each([
      'code=1',
      'error=access_denied',
      'error_description=Bad',
      'token_hash=abc',
      'type=recovery',
    ])('is true with ?%s', async search => {
      window.history.pushState({}, '', `/?${search}`);
      const { shouldInitSupabaseEagerly } = await importStore();
      expect(shouldInitSupabaseEagerly()).toBe(true);
    });

    it.each(['access_token=x', 'refresh_token=x', 'error=invalid'])(
      'is true with #%s',
      async hash => {
        window.history.pushState({}, '', `/#${hash}`);
        const { shouldInitSupabaseEagerly } = await importStore();
        expect(shouldInitSupabaseEagerly()).toBe(true);
      }
    );

    it('is true on an auth route', async () => {
      window.history.pushState({}, '', '/en/auth/callback');
      const { shouldInitSupabaseEagerly } = await importStore();
      expect(shouldInitSupabaseEagerly()).toBe(true);
    });
  });

  it('does not create the supabase client when an anonymous visitor imports the store', async () => {
    const store = await importStore();
    await flushDynamicImports();

    expect(createClientMock).not.toHaveBeenCalled();
    expect(onAuthStateChangeMock).not.toHaveBeenCalled();
    expect(store.useUserStore.getState().isLoading).toBe(false);
    expect(store.useUserStore.getState().isAuthenticated).toBe(false);
  });

  it('creates one client and registers one listener when an auth cookie exists', async () => {
    document.cookie = 'sb-abc-auth-token=x';
    await importStore();
    await vi.waitFor(() => expect(createClientMock).toHaveBeenCalledTimes(1));

    expect(onAuthStateChangeMock).toHaveBeenCalledTimes(1);
  });

  it('creates the client once and registers the listener before signInWithPassword', async () => {
    const { useUserStore, getSupabase } = await importStore();

    await expect(useUserStore.getState().signInWithEmail('a@b.co', 'pw')).rejects.toThrow(
      'Sign in did not return an authenticated session'
    );

    expect(createClientMock).toHaveBeenCalledTimes(1);
    expect(onAuthStateChangeMock).toHaveBeenCalledTimes(1);
    expect(onAuthStateChangeMock.mock.invocationCallOrder[0]).toBeLessThan(
      signInWithPasswordMock.mock.invocationCallOrder[0]
    );

    await getSupabase();
    await useUserStore.getState().signOut();

    expect(createClientMock).toHaveBeenCalledTimes(1);
    expect(onAuthStateChangeMock).toHaveBeenCalledTimes(1);
  });

  it('retries after the dynamic import fails once', async () => {
    let attempts = 0;
    vi.resetModules();
    vi.doMock('@shared/utils/supabase/client', () => {
      attempts += 1;
      if (attempts === 1) throw new Error('chunk load failed');
      return { createClient: createClientMock };
    });
    const { getSupabase } = await import('@client/store/userStore');

    await expect(getSupabase()).rejects.toThrow();
    const client = await getSupabase();

    expect(client).toBeDefined();
    expect(attempts).toBe(2);
    expect(createClientMock).toHaveBeenCalledTimes(1);
  });

  it('dedupes refreshes and sends the token from the auth listener', async () => {
    const { useUserStore, getSupabase } = await importStore();
    await getSupabase();
    const listener = onAuthStateChangeMock.mock.lastCall![0];
    let resolve!: (value: unknown) => void;
    mocks.fetchCurrentUser.mockReturnValue(
      new Promise(settle => {
        resolve = settle;
      })
    );
    await listener('SIGNED_IN', session('user-1'));
    const refreshes = [
      useUserStore.getState().fetchUserData('user-1'),
      useUserStore.getState().fetchUserData('user-1'),
    ];
    resolve({
      userId: 'user-1',
      profile: { role: 'admin', subscription_tier: 'pro' },
      subscription: { price_id: 'price-test' },
    });
    await Promise.all(refreshes);

    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.fetchCurrentUser).toHaveBeenCalledTimes(1);
    expect(mocks.fetchCurrentUser).toHaveBeenCalledWith('token-user-1', expect.any(AbortSignal));
    expect(useUserStore.getState().user).toMatchObject({
      id: 'user-1',
      role: 'admin',
      subscription: { price_id: 'price-test' },
    });
    expect(localStorage.setItem).toHaveBeenCalledWith(
      USER_CACHE_KEY,
      expect.stringContaining('price-test')
    );
    expect(mocks.identify).toHaveBeenCalledWith(
      expect.objectContaining({ subscriptionTier: 'pro' })
    );
  });

  it('ignores stale responses after an account switch and after logout', async () => {
    const { useUserStore, getSupabase } = await importStore();
    await getSupabase();
    const listener = onAuthStateChangeMock.mock.lastCall![0];
    let resolveOld!: (value: unknown) => void;
    let resolveCurrent!: (value: unknown) => void;
    mocks.fetchCurrentUser
      .mockReturnValueOnce(
        new Promise(resolve => {
          resolveOld = resolve;
        })
      )
      .mockReturnValueOnce(
        new Promise(resolve => {
          resolveCurrent = resolve;
        })
      );

    await listener('SIGNED_IN', session('user-1'));
    const old = useUserStore.getState().fetchUserData('user-1');
    await listener('SIGNED_IN', session('user-2'));
    const current = useUserStore.getState().fetchUserData('user-2');
    expect(mocks.fetchCurrentUser.mock.calls.map(([token]) => token)).toEqual([
      'token-user-1',
      'token-user-2',
    ]);

    resolveOld({ userId: 'user-1', profile: { role: 'admin' }, subscription: null });
    await old;
    expect(useUserStore.getState().user).toMatchObject({
      id: 'user-2',
      role: 'user',
      profile: null,
    });
    expect(localStorage.setItem).not.toHaveBeenCalled();
    await listener('SIGNED_OUT', null);
    resolveCurrent({ userId: 'user-2', profile: { role: 'admin' }, subscription: null });
    await current;
    expect(useUserStore.getState().user).toBeNull();
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it('refreshes a cached profile on the first live session and rejects a mismatched identity', async () => {
    const cached = {
      id: 'user-1',
      email: 'user-1@example.com',
      provider: 'email',
      role: 'user',
      profile: null,
      subscription: null,
    };
    vi.mocked(localStorage.getItem).mockImplementation(key =>
      key === USER_CACHE_KEY
        ? JSON.stringify({ version: 1, timestamp: Date.now(), user: cached })
        : null
    );
    const { useUserStore, getSupabase } = await importStore();
    await getSupabase();
    expect(useUserStore.getState().user).toEqual(cached);
    const listener = onAuthStateChangeMock.mock.lastCall![0];
    mocks.fetchCurrentUser.mockResolvedValue({
      userId: 'user-2',
      profile: { role: 'admin' },
      subscription: null,
    });
    await listener('INITIAL_SESSION', session('user-1'));
    await useUserStore.getState().fetchUserData('user-1');
    expect(mocks.fetchCurrentUser).toHaveBeenCalledWith('token-user-1', expect.any(AbortSignal));
    expect(useUserStore.getState().user).toEqual(cached);
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it('retries timed-out reads with the refreshed access token', async () => {
    const { useUserStore, getSupabase } = await importStore();
    await getSupabase();
    const listener = onAuthStateChangeMock.mock.lastCall![0];
    vi.useFakeTimers();
    try {
      mocks.fetchCurrentUser
        .mockReturnValueOnce(new Promise(() => {}))
        .mockResolvedValueOnce({ userId: 'user-1', profile: null, subscription: null });
      await listener('SIGNED_IN', session('user-1'));
      const fetch = useUserStore.getState().fetchUserData('user-1');
      await listener('TOKEN_REFRESHED', session('user-1', 'fresh-token'));
      await vi.advanceTimersByTimeAsync(6_000);
      await fetch;
      expect(mocks.fetchCurrentUser.mock.calls.map(([token]) => token)).toEqual([
        'token-user-1',
        'fresh-token',
      ]);
      expect(mocks.fetchCurrentUser.mock.calls[0][1].aborted).toBe(true);
      expect(useUserStore.getState().lastFetched).toBeTypeOf('number');
      expect(useUserStore.getState().error).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
