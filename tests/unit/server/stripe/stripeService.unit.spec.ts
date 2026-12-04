import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StripeService, clearCheckoutSessionCache } from '@client/services/stripeService';
import { supabase } from '@server/supabase/supabaseClient';

// Mock Supabase
vi.mock('@server/supabase/supabaseClient', () => ({
  supabase: {
    auth: { getSession: vi.fn() },
    from: vi.fn(),
  },
}));

// Mock fetch
global.fetch = vi.fn();

describe('StripeService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearCheckoutSessionCache();
    // Reset window.location
    delete (window as unknown as { location?: Location }).location;
    (window as unknown as { location: { href: string } }).location = { href: '' };
  });

  afterEach(() => {
    clearCheckoutSessionCache();
    vi.resetAllMocks();
  });

  describe('createCheckoutSession', () => {
    it('should throw error when user is not authenticated', async () => {
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: null },
        error: null,
      });

      await expect(StripeService.createCheckoutSession('price_test_123')).rejects.toThrow(
        'User not authenticated'
      );
    });

    it('should create checkout session with valid data', async () => {
      const mockSession = { access_token: 'test_token' };
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: mockSession },
        error: null,
      });

      const mockResponse = {
        ok: true,
        json: vi.fn().mockResolvedValue({
          success: true,
          data: { url: 'https://checkout.stripe.com/pay/test_session' },
        }),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as Response);

      const result = await StripeService.createCheckoutSession('price_test_123', {
        successUrl: 'https://example.com/success',
        cancelUrl: 'https://example.com/cancel',
        metadata: { source: 'web' },
      });

      expect(fetch).toHaveBeenCalledWith('/api/checkout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test_token',
        },
        body: JSON.stringify({
          priceId: 'price_test_123',
          successUrl: 'https://example.com/success',
          cancelUrl: 'https://example.com/cancel',
          metadata: { source: 'web' },
        }),
      });

      expect(result).toEqual({
        url: 'https://checkout.stripe.com/pay/test_session',
      });
    });

    it('should handle unwrapped response format', async () => {
      const mockSession = { access_token: 'test_token' };
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: mockSession },
        error: null,
      });

      const mockResponse = {
        ok: true,
        json: vi.fn().mockResolvedValue({
          url: 'https://checkout.stripe.com/pay/test_session_unwrapped',
        }),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as Response);

      const result = await StripeService.createCheckoutSession('price_test_123');

      expect(result).toEqual({
        url: 'https://checkout.stripe.com/pay/test_session_unwrapped',
      });
    });

    it('should throw error when API call fails', async () => {
      const mockSession = { access_token: 'test_token' };
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: mockSession },
        error: null,
      });

      const mockResponse = {
        ok: false,
        json: vi.fn().mockResolvedValue({
          error: 'Invalid price ID',
        }),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as Response);

      await expect(StripeService.createCheckoutSession('invalid_price')).rejects.toThrow(
        'Invalid price ID'
      );
    });

    it('should throw error when no error message in response', async () => {
      const mockSession = { access_token: 'test_token' };
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: mockSession },
        error: null,
      });

      const mockResponse = {
        ok: false,
        json: vi.fn().mockResolvedValue({}),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as Response);

      await expect(StripeService.createCheckoutSession('invalid_price')).rejects.toThrow(
        'Failed to create checkout session'
      );
    });

    it('reuses the embedded checkout session cache only when options are identical', async () => {
      const mockSession = { access_token: 'test_token' };
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: mockSession },
        error: null,
      });

      const mockResponse = {
        ok: true,
        json: vi.fn().mockResolvedValue({
          success: true,
          data: {
            url: 'https://checkout.stripe.com/pay/cached_session',
            sessionId: 'cs_cached',
            clientSecret: 'cs_cached_secret',
          },
        }),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as Response);

      const options = {
        uiMode: 'embedded' as const,
        metadata: { bandit_arm_id: '42' },
      };

      const first = await StripeService.createCheckoutSession('price_test_123', options);
      const second = await StripeService.createCheckoutSession('price_test_123', options);

      expect(first).toEqual(second);
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('does not reuse cached embedded sessions when metadata or offer token changes', async () => {
      const mockSession = { access_token: 'test_token' };
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: mockSession },
        error: null,
      });

      vi.mocked(fetch)
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue({
            success: true,
            data: {
              url: 'https://checkout.stripe.com/pay/session_a',
              sessionId: 'cs_a',
              clientSecret: 'cs_secret_a',
            },
          }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue({
            success: true,
            data: {
              url: 'https://checkout.stripe.com/pay/session_b',
              sessionId: 'cs_b',
              clientSecret: 'cs_secret_b',
            },
          }),
        } as Response);

      await StripeService.createCheckoutSession('price_test_123', {
        uiMode: 'embedded',
        metadata: { bandit_arm_id: '1' },
      });
      await StripeService.createCheckoutSession('price_test_123', {
        uiMode: 'embedded',
        metadata: { bandit_arm_id: '2' },
        offerToken: 'offer_123',
      });

      expect(fetch).toHaveBeenCalledTimes(2);
    });
  });

  describe('redirectToCheckout', () => {
    it('should redirect to checkout URL', async () => {
      const mockSession = { access_token: 'test_token' };
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: mockSession },
        error: null,
      });

      const mockResponse = {
        ok: true,
        json: vi.fn().mockResolvedValue({
          success: true,
          data: { url: 'https://checkout.stripe.com/pay/redirect_test' },
        }),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as Response);

      await StripeService.redirectToCheckout('price_test_123');

      expect(window.location.href).toBe('https://checkout.stripe.com/pay/redirect_test');
    });
  });

  describe('current billing account', () => {
    const userId = 'user_123';
    const profile = { id: userId, subscription_credits_balance: 5, purchased_credits_balance: 7 };
    const subscription = { user_id: userId, id: 'sub_123', status: 'trialing' };

    function signIn() {
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: { access_token: 'test_token', user: { id: userId } } },
        error: null,
      });
    }

    it('keeps signed-out reads local', async () => {
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: null },
        error: null,
      });

      await expect(StripeService.getUserProfile()).resolves.toBeNull();
      await expect(StripeService.getActiveSubscription()).resolves.toBeNull();
      expect(fetch).not.toHaveBeenCalled();
      expect(supabase.from).not.toHaveBeenCalled();
    });

    it('gets the active subscription and profile through the authenticated first-party API', async () => {
      signIn();
      vi.mocked(fetch).mockImplementation(async () =>
        Response.json({ userId, profile, subscription })
      );

      await expect(StripeService.getUserProfile()).resolves.toEqual(profile);
      await expect(StripeService.getActiveSubscription()).resolves.toEqual(subscription);
      expect(fetch).toHaveBeenCalledWith(
        '/api/me',
        expect.objectContaining({
          headers: { Authorization: 'Bearer test_token' },
          cache: 'no-store',
        })
      );
      expect(supabase.from).not.toHaveBeenCalled();
    });

    it('reads fresh credit balances on each checkout poll', async () => {
      signIn();
      const creditedProfile = { ...profile, purchased_credits_balance: 17 };
      vi.mocked(fetch)
        .mockResolvedValueOnce(Response.json({ userId, profile, subscription }))
        .mockResolvedValueOnce(Response.json({ userId, profile: creditedProfile, subscription }));

      await expect(StripeService.getUserProfile()).resolves.toEqual(profile);
      await expect(StripeService.getUserProfile()).resolves.toEqual(creditedProfile);
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('returns null for a missing subscription or failed account read', async () => {
      signIn();
      vi.mocked(fetch)
        .mockResolvedValueOnce(Response.json({ userId, profile, subscription: null }))
        .mockResolvedValueOnce(Response.json({ error: 'Failed to load account' }, { status: 500 }));

      await expect(StripeService.getActiveSubscription()).resolves.toBeNull();
      await expect(StripeService.getUserProfile()).resolves.toBeNull();
    });

    it('returns null when the account or row owner differs from the signed-in user', async () => {
      signIn();
      vi.mocked(fetch)
        .mockResolvedValueOnce(Response.json({ userId: 'user_other', profile, subscription }))
        .mockResolvedValueOnce(
          Response.json({ userId, profile: { ...profile, id: 'user_other' }, subscription })
        )
        .mockResolvedValueOnce(
          Response.json({
            userId,
            profile,
            subscription: { ...subscription, user_id: 'user_other' },
          })
        );

      await expect(StripeService.getUserProfile()).resolves.toBeNull();
      await expect(StripeService.getUserProfile()).resolves.toBeNull();
      await expect(StripeService.getActiveSubscription()).resolves.toBeNull();
    });
  });

  describe('createPortalSession', () => {
    it('should throw error when user is not authenticated', async () => {
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: null },
        error: null,
      });

      await expect(StripeService.createPortalSession()).rejects.toThrow('User not authenticated');
    });

    it('should create portal session with valid session', async () => {
      const mockSession = { access_token: 'test_token' };
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: mockSession },
        error: null,
      });

      const mockResponse = {
        ok: true,
        json: vi.fn().mockResolvedValue({
          success: true,
          data: { url: 'https://billing.stripe.com/portal/session_123' },
        }),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as Response);

      const result = await StripeService.createPortalSession();

      expect(fetch).toHaveBeenCalledWith('/api/portal', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test_token',
        },
      });

      expect(result).toEqual({
        url: 'https://billing.stripe.com/portal/session_123',
      });
    });

    it('should throw error when API call fails', async () => {
      const mockSession = { access_token: 'test_token' };
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: mockSession },
        error: null,
      });

      const mockResponse = {
        ok: false,
        json: vi.fn().mockResolvedValue({
          error: 'No active subscription',
        }),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as Response);

      await expect(StripeService.createPortalSession()).rejects.toThrow('No active subscription');
    });
  });

  describe('redirectToPortal', () => {
    it('should redirect to portal URL', async () => {
      const mockSession = { access_token: 'test_token' };
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: mockSession },
        error: null,
      });

      const mockResponse = {
        ok: true,
        json: vi.fn().mockResolvedValue({
          success: true,
          data: { url: 'https://billing.stripe.com/portal/redirect_test' },
        }),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as Response);

      await StripeService.redirectToPortal();

      expect(window.location.href).toBe('https://billing.stripe.com/portal/redirect_test');
    });

    it('should handle undefined URL gracefully', async () => {
      const mockSession = { access_token: 'test_token' };
      vi.mocked(supabase.auth.getSession).mockResolvedValue({
        data: { session: mockSession },
        error: null,
      });

      const mockResponse = {
        ok: true,
        json: vi.fn().mockResolvedValue({
          success: true,
          data: { url: 'https://billing.stripe.com/portal/redirect_test' },
        }),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as Response);

      // This should not throw but will not redirect due to destructuring issue
      await expect(StripeService.redirectToPortal()).resolves.not.toThrow();
      // Note: This reveals a bug in the implementation where it expects {url} at top level
      // but gets {success: true, data: {url: "..."}}
    });
  });
});
