import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PENDING_KEY = 'miu_pending_signup_conversion';

type TWindowWithGtag = Window & { gtag?: (...args: unknown[]) => void };

// The native session cookie decides who is signed in: /api/me answers with the owner.
const me = vi.hoisted(() => ({
  current: 'user-a' as string | null,
  error: false,
}));

vi.mock('@client/utils/current-user', () => ({
  fetchCurrentUser: async () => {
    if (me.error) throw Object.assign(new Error('unavailable'), { status: 503 });
    if (!me.current) throw Object.assign(new Error('unauthorized'), { status: 401 });
    return { userId: me.current };
  },
}));

const { mockLoadAnalytics } = vi.hoisted(() => ({ mockLoadAnalytics: vi.fn() }));
vi.mock('@client/utils/loadAnalytics', () => ({ loadAnalytics: mockLoadAnalytics }));

function makeAnalytics(enabled = true) {
  return {
    isEnabled: vi.fn(() => enabled),
    getConsent: vi.fn(() => 'granted'),
    track: vi.fn(),
  };
}

function setupResponse(owner: string | undefined = 'user-a') {
  return {
    ok: true,
    json: async () => ({
      success: true,
      setupStatus: 'complete',
      accountCreated: true,
      signupMethod: 'google',
      ...(owner ? { signupUserId: owner } : {}),
    }),
  } as unknown as Response;
}

/** A fresh module graph is what a redirect or a reload gives the next page. */
async function loadPage() {
  vi.resetModules();
  const [{ completeAccountSetup }, { flushSignupConversion }] = await Promise.all([
    import('@client/utils/account-setup'),
    import('@client/analytics/signup-conversion'),
  ]);
  return { completeAccountSetup, flushSignupConversion };
}

const setupFetch = (owner?: string) =>
  vi.fn().mockResolvedValue(setupResponse(owner)) as unknown as typeof fetch;
const pendingMarker = () => window.sessionStorage.getItem(PENDING_KEY);

describe('a pending signup belongs to the account that won it', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.sessionStorage.clear();
    (window as TWindowWithGtag).gtag = vi.fn();
    me.current = 'user-a';
    me.error = false;
    mockLoadAnalytics.mockReset();
    mockLoadAnalytics.mockResolvedValue(makeAnalytics(false));
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (window as TWindowWithGtag).gtag;
  });

  it('A then B in another tab: the next page checks the session and drops A', async () => {
    const first = await loadPage();
    await first.completeAccountSetup(setupFetch());

    me.current = 'user-b';
    const next = await loadPage();
    const analytics = makeAnalytics();
    await next.flushSignupConversion(analytics);
    await vi.advanceTimersByTimeAsync(600);

    expect(analytics.track).not.toHaveBeenCalled();
    expect(pendingMarker()).toBeNull();
  });

  it('a setup answered for another account than the signed-in one marks nothing', async () => {
    me.current = 'user-b';
    const page = await loadPage();
    await page.completeAccountSetup(setupFetch('user-a'));

    expect(pendingMarker()).toBeNull();
  });

  it('an account lookup error defers, then the same account still reports once', async () => {
    const first = await loadPage();
    await first.completeAccountSetup(setupFetch());

    me.error = true;
    const next = await loadPage();
    const analytics = makeAnalytics();
    await next.flushSignupConversion(analytics);
    expect(analytics.track).not.toHaveBeenCalled();
    expect(pendingMarker()).not.toBeNull();

    me.error = false;
    await vi.advanceTimersByTimeAsync(600);

    expect(analytics.track).toHaveBeenCalledTimes(1);
    expect(pendingMarker()).toBeNull();
  });

  it('a resolved signed-out session discards the conversion', async () => {
    const first = await loadPage();
    await first.completeAccountSetup(setupFetch());

    me.current = null;
    const next = await loadPage();
    const analytics = makeAnalytics();
    await next.flushSignupConversion(analytics);
    await vi.advanceTimersByTimeAsync(600);

    expect(analytics.track).not.toHaveBeenCalled();
    expect(pendingMarker()).toBeNull();
  });

  it('a response that does not name the owner marks nothing', async () => {
    const page = await loadPage();
    await page.completeAccountSetup(setupFetch(''));

    expect(pendingMarker()).toBeNull();
  });

  it('control: the same account keeps its conversion across a redirect and reports once, with no identity', async () => {
    const first = await loadPage();
    await first.completeAccountSetup(setupFetch());
    expect(pendingMarker()).not.toBeNull();

    const next = await loadPage();
    const analytics = makeAnalytics();
    await next.flushSignupConversion(analytics);
    await next.flushSignupConversion(analytics);
    await vi.advanceTimersByTimeAsync(600);

    expect(analytics.track).toHaveBeenCalledTimes(1);
    expect(analytics.track).toHaveBeenCalledWith('signup_completed', { method: 'google' });
    expect(pendingMarker()).toBeNull();
  });
});
