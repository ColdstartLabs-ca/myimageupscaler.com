import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * PageViewTracker's effect runs before AnalyticsProvider's init effect, so the landing
 * trackPageView() of every full page load sees isEnabled() === false. First-touch capture
 * must therefore happen in init(), or ad clicks never reach localStorage (Stripe checkout
 * metadata) or the Amplitude user properties.
 */
describe('Analytics Client - first-touch capture on init', () => {
  const setOnce = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    setOnce.mockReset();
    document.cookie = `miu_first_touch_utm=${encodeURIComponent(
      JSON.stringify({ utmSource: 'bing', utmMedium: 'cpc', landingPage: '/scale/upscale-8x' })
    )}; path=/`;
    vi.mocked(localStorage.getItem).mockImplementation((key: string) =>
      key === 'pp_analytics_consent'
        ? JSON.stringify({ analytics: 'granted', updatedAt: Date.now() })
        : null
    );
    vi.doMock('@amplitude/analytics-browser', () => ({
      init: vi.fn(),
      track: vi.fn(),
      identify: vi.fn(),
      setUserId: vi.fn(),
      reset: vi.fn(),
      Identify: class {
        setOnce = setOnce;
        set = vi.fn();
      },
    }));
  });

  afterEach(() => {
    document.cookie = 'miu_first_touch_utm=; path=/; max-age=0';
    vi.restoreAllMocks();
  });

  test('stores the middleware cookie and sets Amplitude user props without a page view', async () => {
    const { analytics } = await import('../../../../client/analytics/analyticsClient');

    await analytics.init('test-api-key');

    const stored = vi
      .mocked(localStorage.setItem)
      .mock.calls.find(([key]) => key === 'miu_first_touch_utm');
    expect(stored && JSON.parse(stored[1])).toMatchObject({ utmSource: 'bing', utmMedium: 'cpc' });
    expect(setOnce).toHaveBeenCalledWith('first_touch_utm_source', 'bing');
    expect(setOnce).toHaveBeenCalledWith('first_touch_utm_medium', 'cpc');
  });
});
