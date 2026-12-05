import { describe, test, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  verifyApiAuth: vi.fn(),
  changeD1Subscription: vi.fn(),
  database: { prepare: vi.fn(), batch: vi.fn() },
}));

vi.mock('@/lib/middleware/auth', () => ({ verifyApiAuth: mocks.verifyApiAuth }));
vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => mocks.database,
}));
vi.mock('@server/cloudflare/subscription-plan-change', () => ({
  changeD1Subscription: mocks.changeD1Subscription,
  D1PlanChangeConflict: class extends Error {
    constructor(
      message: string,
      readonly code = 'PLAN_CHANGE_CONFLICT',
      readonly status = 409
    ) {
      super(message);
    }
  },
}));
vi.mock('@shared/config/stripe', () => ({
  assertKnownPriceId: vi.fn((priceId: string) => {
    if (priceId === 'price_pack') return { type: 'pack', key: 'small' };
    if (priceId === 'price_pro') return { type: 'plan', key: 'pro' };
    throw new Error(`Unknown price ID: ${priceId}`);
  }),
  getPlanForPriceId: vi.fn((priceId: string) =>
    priceId === 'price_pro' ? { key: 'pro', name: 'Professional', creditsPerMonth: 1000 } : null
  ),
}));

import { POST } from '../../../app/api/subscription/change/route';
import { D1PlanChangeConflict } from '@server/cloudflare/subscription-plan-change';

function request(body: unknown) {
  return new NextRequest('http://localhost/api/subscription/change', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('POST /api/subscription/change', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyApiAuth.mockResolvedValue({ user: { id: 'user_1' } });
  });

  test('returns the auth error response for an unauthenticated caller', async () => {
    mocks.verifyApiAuth.mockResolvedValue({
      error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    });
    const response = await POST(request({ targetPriceId: 'price_pro' }));
    expect(response.status).toBe(401);
    expect(mocks.changeD1Subscription).not.toHaveBeenCalled();
  });

  test('rejects an invalid body and invalid JSON before touching D1', async () => {
    expect((await POST(request({}))).status).toBe(400);
    const invalid = await POST(request('not-json'));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: 'INVALID_JSON' } });
    expect(mocks.changeD1Subscription).not.toHaveBeenCalled();
  });

  test('rejects unknown prices and non-plan prices', async () => {
    const unknown = await POST(request({ targetPriceId: 'price_unknown' }));
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ error: { code: 'INVALID_PRICE_ID' } });
    const pack = await POST(request({ targetPriceId: 'price_pack' }));
    expect(pack.status).toBe(400);
    expect(mocks.changeD1Subscription).not.toHaveBeenCalled();
  });

  test('delegates the verified owner and target plan to the D1 plan change', async () => {
    mocks.changeD1Subscription.mockResolvedValue({ new_price_id: 'price_pro' });
    const response = await POST(request({ targetPriceId: 'price_pro' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { new_price_id: 'price_pro' } });
    expect(mocks.changeD1Subscription).toHaveBeenCalledWith(
      mocks.database,
      'user_1',
      expect.objectContaining({ key: 'pro' }),
      'price_pro'
    );
  });

  test('maps a plan change conflict to its status and code', async () => {
    mocks.changeD1Subscription.mockRejectedValue(
      new D1PlanChangeConflict('Target plan is the same as current plan', 'SAME_PLAN', 400)
    );
    const response = await POST(request({ targetPriceId: 'price_pro' }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      success: false,
      error: { code: 'SAME_PLAN', message: 'Target plan is the same as current plan' },
    });
  });

  test('returns 500 for an unexpected plan change failure', async () => {
    mocks.changeD1Subscription.mockRejectedValue(new Error('Stripe unavailable'));
    const response = await POST(request({ targetPriceId: 'price_pro' }));
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
  });
});
