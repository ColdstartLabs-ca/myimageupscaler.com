import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { STRIPE_PRICES } from '@shared/config/stripe';

const mocks = vi.hoisted(() => ({
  verifyApiAuth: vi.fn(),
  prepare: vi.fn(),
  bind: vi.fn(),
  batch: vi.fn(),
}));

vi.mock('@/lib/middleware/auth', () => ({ verifyApiAuth: mocks.verifyApiAuth }));
vi.mock('@server/cloudflare/account-database', () => ({
  configuredAccountDatabase: () => ({ prepare: mocks.prepare, batch: mocks.batch }),
}));

import { POST } from '@app/api/checkout/offer/route';

describe('POST /api/checkout/offer', () => {
  const mockUserId = 'user_test_123';
  const mockAuthHeader = `Bearer mock_token_${mockUserId}`;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyApiAuth.mockResolvedValue({ user: { id: mockUserId } });
    mocks.prepare.mockReturnValue({ bind: mocks.bind });
    mocks.bind.mockReturnValue('statement');
    mocks.batch.mockResolvedValue([{ results: [] }]);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-07T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function mockRequest(authHeader: string | null, body: { priceId: string }) {
    const headers = new Headers();
    if (authHeader) {
      headers.set('authorization', authHeader);
    }

    return new Request('https://example.com/api/checkout/offer', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  }

  describe('authentication', () => {
    test('returns 401 when the session is not authenticated', async () => {
      mocks.verifyApiAuth.mockResolvedValue({
        error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
      });
      const request = await mockRequest(null, { priceId: STRIPE_PRICES.HOBBY_MONTHLY });

      const response = await POST(request as never);

      expect(response.status).toBe(401);
      const data = await response.json();
      expect(data).toEqual({ success: false, error: 'Unauthorized' });
    });

    test('returns 403 for an invalid request origin', async () => {
      mocks.verifyApiAuth.mockResolvedValue({
        error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
      });
      const request = await mockRequest(mockAuthHeader, { priceId: STRIPE_PRICES.HOBBY_MONTHLY });

      const response = await POST(request as never);

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ success: false, error: 'Invalid request origin' });
    });
  });

  describe('request validation', () => {
    beforeEach(() => {
      mocks.verifyApiAuth.mockResolvedValue({ user: { id: mockUserId } });
    });

    test('returns 400 when priceId is missing', async () => {
      const request = await mockRequest(mockAuthHeader, { priceId: '' as string });

      const response = await POST(request as never);

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.success).toBe(false);
      expect(data.error).toContain('not eligible');
    });

    test('returns 400 for ineligible price IDs', async () => {
      const ineligiblePrices = [
        STRIPE_PRICES.HOBBY_YEARLY,
        STRIPE_PRICES.PRO_MONTHLY,
        STRIPE_PRICES.PRO_YEARLY,
        'price_unknown',
      ];

      for (const priceId of ineligiblePrices) {
        const request = await mockRequest(mockAuthHeader, { priceId });
        const response = await POST(request as never);

        expect(response.status).toBe(400);
        const data = await response.json();
        expect(data.success).toBe(false);
        expect(data.error).toContain('not eligible');
      }
    });

    test('returns 400 when request body is missing priceId', async () => {
      const headers = new Headers();
      headers.set('authorization', mockAuthHeader);

      const request = new Request('https://example.com/api/checkout/offer', {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });

      const response = await POST(request);

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.success).toBe(false);
    });
  });

  describe('existing subscription check', () => {
    beforeEach(() => {
      mocks.verifyApiAuth.mockResolvedValue({ user: { id: mockUserId } });
    });

    test('returns 409 when user has active subscription', async () => {
      mocks.batch.mockResolvedValue([{ results: [{ id: 'sub_existing' }] }]);

      const request = await mockRequest(mockAuthHeader, { priceId: STRIPE_PRICES.HOBBY_MONTHLY });

      const response = await POST(request as never);

      expect(response.status).toBe(409);
      const data = await response.json();
      expect(data).toEqual({
        success: false,
        error: 'Existing subscriptions are not eligible for this offer',
      });
    });

    test('returns 409 when user has trialing subscription', async () => {
      mocks.batch.mockResolvedValue([{ results: [{ id: 'sub_trialing' }] }]);

      const request = await mockRequest(mockAuthHeader, { priceId: STRIPE_PRICES.HOBBY_MONTHLY });

      const response = await POST(request as never);

      expect(response.status).toBe(409);
      const data = await response.json();
      expect(data.success).toBe(false);
    });
  });

  describe('successful offer issuance', () => {
    test('returns 200 with rescue offer for eligible user', async () => {
      const request = await mockRequest(mockAuthHeader, { priceId: STRIPE_PRICES.HOBBY_MONTHLY });

      const response = await POST(request as never);

      expect(response.status).toBe(200);
      const data = await response.json();

      expect(data.success).toBe(true);
      expect(data.data).toMatchObject({
        discountPercent: 20,
        priceId: STRIPE_PRICES.HOBBY_MONTHLY,
      });
      expect(data.data.offerToken).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
      expect(data.data.expiresAt).toBeDefined();
    });

    test('includes correct expiration time in offer', async () => {
      vi.setSystemTime(new Date('2026-04-07T12:00:00.000Z'));

      const request = await mockRequest(mockAuthHeader, { priceId: STRIPE_PRICES.HOBBY_MONTHLY });

      const response = await POST(request as never);
      const data = await response.json();

      const expiresAt = new Date(data.data.expiresAt);
      const expectedExpiry = new Date('2026-04-07T12:10:00.000Z');

      expect(expiresAt.getTime()).toBe(expectedExpiry.getTime());
    });

    test('generates unique tokens for each request', async () => {
      const request1 = await mockRequest(mockAuthHeader, { priceId: STRIPE_PRICES.HOBBY_MONTHLY });
      const response1 = await POST(request1 as unknown as Request);
      const data1 = await response1.json();

      // Advance time to ensure different timestamps
      vi.advanceTimersByTime(1);

      const request2 = await mockRequest(mockAuthHeader, { priceId: STRIPE_PRICES.HOBBY_MONTHLY });
      const response2 = await POST(request2 as unknown as Request);
      const data2 = await response2.json();

      expect(data1.data.offerToken).not.toBe(data2.data.offerToken);
    });
  });

  describe('error handling', () => {
    test('returns 500 on unexpected errors', async () => {
      mocks.verifyApiAuth.mockImplementation(() => {
        throw new Error('Database connection failed');
      });

      const request = await mockRequest(mockAuthHeader, { priceId: STRIPE_PRICES.HOBBY_MONTHLY });

      const response = await POST(request as never);

      expect(response.status).toBe(500);
      const data = await response.json();
      expect(data.success).toBe(false);
      expect(data.error).toContain('Failed to create rescue offer');
    });

    test('handles invalid JSON in request body', async () => {
      const headers = new Headers();
      headers.set('authorization', mockAuthHeader);

      const request = new Request('https://example.com/api/checkout/offer', {
        method: 'POST',
        headers,
        body: 'invalid-json',
      });

      const response = await POST(request);

      expect(response.status).toBe(500);
    });
  });

  describe('subscription query behavior', () => {
    test('queries active and trialing subscriptions for the owner, limited to one row', async () => {
      const request = await mockRequest(mockAuthHeader, { priceId: STRIPE_PRICES.HOBBY_MONTHLY });
      await POST(request as never);

      expect(mocks.prepare).toHaveBeenCalledWith(
        "SELECT id FROM subscriptions WHERE user_id = ? AND status IN ('active','trialing') LIMIT 1"
      );
      expect(mocks.bind).toHaveBeenCalledWith(mockUserId);
    });
  });
});
