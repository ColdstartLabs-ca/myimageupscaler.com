import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientEnv } from '@shared/config/env';

const NATIVE_HINT_KEY = `${clientEnv.CACHE_USER_KEY_PREFIX}_native_session`;
const USER_CACHE_KEY = `${clientEnv.CACHE_USER_KEY_PREFIX}_user_cache`;

const mocks = vi.hoisted(() => ({ fetchCurrentUser: vi.fn(), identify: vi.fn() }));

vi.mock('@client/utils/current-user', () => ({ fetchCurrentUser: mocks.fetchCurrentUser }));
vi.mock('@client/utils/loadAnalytics', () => ({
  loadAnalytics: async () => ({ identify: mocks.identify, reset: vi.fn() }),
}));

const account = {
  userId: 'native-user',
  email: 'native@example.test',
  profile: { role: 'user' },
  subscription: null,
};

async function importStore(): Promise<typeof import('@client/store/userStore')> {
  vi.resetModules();
  return import('@client/store/userStore');
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function rememberNativeSession(): void {
  vi.mocked(localStorage.getItem).mockImplementation(key => (key === NATIVE_HINT_KEY ? '1' : null));
}

describe('userStore native session', () => {
  beforeEach(() => {
    window.history.pushState({}, '', '/');
    vi.mocked(localStorage.getItem).mockReturnValue(null);
    mocks.fetchCurrentUser.mockReset();
    mocks.identify.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('restores a dashboard account with the verified native cookie', async () => {
    window.history.pushState({}, '', '/dashboard');
    mocks.fetchCurrentUser.mockResolvedValue(account);
    const { useUserStore } = await importStore();
    await flush();
    expect(mocks.fetchCurrentUser).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(useUserStore.getState().isAuthenticated).toBe(true);
    expect(useUserStore.getState().user?.email).toBe('native@example.test');
  });

  describe('routes outside the dashboard', () => {
    it('restores a remembered native session on the pricing page', async () => {
      window.history.pushState({}, '', '/pricing');
      rememberNativeSession();
      mocks.fetchCurrentUser.mockResolvedValue(account);
      const { useUserStore } = await importStore();
      await flush();
      expect(useUserStore.getState().user).toMatchObject({ id: 'native-user', native: true });
      expect(localStorage.setItem).toHaveBeenCalledWith(NATIVE_HINT_KEY, '1');
    });

    it('forgets the hint when the server no longer accepts the cookie', async () => {
      window.history.pushState({}, '', '/pricing');
      rememberNativeSession();
      mocks.fetchCurrentUser.mockRejectedValue(Object.assign(new Error('no'), { status: 401 }));
      await importStore();
      await flush();
      expect(localStorage.removeItem).toHaveBeenCalledWith(NATIVE_HINT_KEY);
    });

    it('does not call the account API for an anonymous visitor', async () => {
      window.history.pushState({}, '', '/pricing');
      const { useUserStore } = await importStore();
      await flush();
      expect(mocks.fetchCurrentUser).not.toHaveBeenCalled();
      expect(useUserStore.getState().isLoading).toBe(false);
      expect(useUserStore.getState().isAuthenticated).toBe(false);
    });
  });

  it('completes native OAuth with the verified cookie', async () => {
    mocks.fetchCurrentUser.mockResolvedValue({ ...account, canChangePassword: false });
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ success: true, setupStatus: 'complete' }));
    const { completeNativeSignIn, useUserStore } = await importStore();
    await completeNativeSignIn();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/users/setup',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(useUserStore.getState().user).toMatchObject({
      id: 'native-user',
      canChangePassword: false,
      native: true,
    });
  });

  describe('sign-in and registration', () => {
    it('shows the confirmation prompt when the email is not verified', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 403 }));
      const { useUserStore } = await importStore();
      await expect(useUserStore.getState().signInWithEmail('a@b.co', 'pw')).rejects.toThrow(
        'Check your email to confirm your account'
      );
    });

    it('rejects bad credentials', async () => {
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(null, { status: 401 }));
      const { useUserStore } = await importStore();
      await expect(useUserStore.getState().signInWithEmail('a@b.co', 'pw')).rejects.toThrow(
        'Invalid email or password'
      );
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/auth/sign-in/email',
        expect.objectContaining({ method: 'POST' })
      );
    });

    it('registers through the native route and asks for email confirmation', async () => {
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(Response.json({ success: true }));
      const { useUserStore } = await importStore();
      await expect(useUserStore.getState().signUpWithEmail('a@b.co', 'pw')).resolves.toEqual({
        emailConfirmationRequired: true,
      });
      expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/sign-up/email');
    });

    it('fails a registration the server refuses', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
      const { useUserStore } = await importStore();
      await expect(useUserStore.getState().signUpWithEmail('a@b.co', 'pw')).rejects.toThrow(
        'Account registration failed'
      );
    });
  });

  it('changes a native password through the application and refreshes the account', async () => {
    window.history.pushState({}, '', '/dashboard');
    mocks.fetchCurrentUser.mockResolvedValue(account);
    const { useUserStore } = await importStore();
    await flush();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ success: true }));
    await useUserStore.getState().changePassword('old-password', 'new-password');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/password/change',
      expect.objectContaining({ method: 'POST' })
    );
    expect(useUserStore.getState().isAuthenticated).toBe(true);
  });

  it('requests a password reset through the native route', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
    const { useUserStore } = await importStore();
    await useUserStore.getState().resetPassword('a@b.co');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/request-password-reset');
  });

  it('dedupes profile refreshes for the signed-in account', async () => {
    window.history.pushState({}, '', '/dashboard');
    mocks.fetchCurrentUser.mockResolvedValueOnce(account);
    const { useUserStore } = await importStore();
    await flush();
    let resolve!: (value: unknown) => void;
    mocks.fetchCurrentUser.mockReturnValue(new Promise(settle => (resolve = settle)));
    const refreshes = [
      useUserStore.getState().fetchUserData('native-user'),
      useUserStore.getState().fetchUserData('native-user'),
    ];
    resolve({
      userId: 'native-user',
      profile: { role: 'admin', subscription_tier: 'pro' },
      subscription: { price_id: 'price-test' },
    });
    await Promise.all(refreshes);

    expect(mocks.fetchCurrentUser).toHaveBeenCalledTimes(2);
    expect(useUserStore.getState().user).toMatchObject({
      id: 'native-user',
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

  it('rejects a profile answer that belongs to another account', async () => {
    window.history.pushState({}, '', '/dashboard');
    mocks.fetchCurrentUser.mockResolvedValueOnce(account);
    const { useUserStore } = await importStore();
    await flush();
    mocks.fetchCurrentUser.mockResolvedValue({
      userId: 'someone-else',
      profile: { role: 'admin' },
      subscription: null,
    });
    await useUserStore.getState().fetchUserData('native-user');
    expect(useUserStore.getState().user?.role).toBe('user');
  });
});
