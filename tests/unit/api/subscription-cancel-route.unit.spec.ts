import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { single, updateEq, updatePayloads, database, verifyApiAuth, batch, bind } = vi.hoisted(
  () => ({
    database: vi.fn(),
    verifyApiAuth: vi.fn(),
    batch: vi.fn(),
    bind: vi.fn(),
    single: vi.fn(),
    updateEq: vi.fn(),
    updatePayloads: [] as Record<string, unknown>[],
  })
);

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: database,
}));
vi.mock('@/lib/middleware/auth', () => ({ verifyApiAuth }));

vi.mock('@server/stripe', () => ({
  stripe: {
    subscriptions: { retrieve: vi.fn(), update: vi.fn() },
    subscriptionSchedules: { retrieve: vi.fn(), release: vi.fn() },
  },
}));
vi.mock('@server/supabase/supabaseAdmin', () => ({
  supabaseAdmin: {
    auth: { getUser: vi.fn() },
    from: vi.fn(() => ({
      select: () => ({
        eq: () => ({ in: () => ({ order: () => ({ limit: () => ({ single }) }) }) }),
      }),
      update: vi.fn((payload: Record<string, unknown>) => {
        updatePayloads.push(payload);
        const query = {
          eq: updateEq,
          select: vi.fn(() => query),
          maybeSingle: vi.fn().mockResolvedValue({
            data: { updated_at: '2026-07-11T20:00:00.000Z' },
            error: null,
          }),
          then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve({ error: null }).then(resolve),
        };
        updateEq.mockImplementation(() => query);
        return query;
      }),
    })),
  },
}));

import { POST } from '@/app/api/subscriptions/cancel/route';
import { STRIPE_PRICES } from '@shared/config/stripe';
import { stripe } from '@server/stripe';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';

describe('subscription cancellation route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updatePayloads.length = 0;
    database.mockReturnValue(undefined);
    vi.mocked(supabaseAdmin.auth.getUser).mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    } as never);
    single.mockResolvedValue({ data: { id: 'sub-1', status: 'active' }, error: null });
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({
      id: 'sub-1',
      schedule: 'sub_sched_retention',
    } as never);
    vi.mocked(stripe.subscriptionSchedules.release).mockResolvedValue({} as never);
    vi.mocked(stripe.subscriptions.update).mockResolvedValue({
      id: 'sub-1',
      cancel_at_period_end: true,
      current_period_end: 1780000000,
    } as never);
  });

  test('releases an attached retention schedule before cancellation', async () => {
    const response = await POST(
      new NextRequest('http://localhost/api/subscriptions/cancel', {
        method: 'POST',
        headers: { authorization: 'Bearer token', 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'Too expensive' }),
      })
    );
    expect(response.status).toBe(200);
    expect(stripe.subscriptionSchedules.release).toHaveBeenCalledWith('sub_sched_retention');
    expect(updateEq.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(stripe.subscriptionSchedules.release).mock.invocationCallOrder[0]
    );
    expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub-1', {
      cancel_at_period_end: true,
    });
    expect(
      vi.mocked(stripe.subscriptionSchedules.release).mock.invocationCallOrder[0]
    ).toBeLessThan(vi.mocked(stripe.subscriptions.update).mock.invocationCallOrder[0]);
  });

  test('does not schedule cancellation when releasing the pending change fails', async () => {
    vi.mocked(stripe.subscriptionSchedules.release).mockRejectedValue(new Error('release failed'));
    const response = await POST(
      new NextRequest('http://localhost/api/subscriptions/cancel', {
        method: 'POST',
        headers: { authorization: 'Bearer token' },
        body: JSON.stringify({}),
      })
    );
    expect(response.status).toBe(500);
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
  });

  test('rolls back the database cancellation claim when Stripe cancellation fails', async () => {
    single.mockResolvedValue({
      data: {
        id: 'sub-1',
        status: 'active',
        cancel_at_period_end: false,
        scheduled_price_id: 'price_hobby',
        scheduled_change_date: '2026-08-01T00:00:00.000Z',
      },
      error: null,
    });
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({
      id: 'sub-1',
      schedule: null,
    } as never);
    vi.mocked(stripe.subscriptions.update).mockRejectedValue(new Error('Stripe unavailable'));

    const response = await POST(
      new NextRequest('http://localhost/api/subscriptions/cancel', {
        method: 'POST',
        headers: { authorization: 'Bearer token' },
        body: JSON.stringify({}),
      })
    );

    expect(response.status).toBe(500);
    expect(updatePayloads).toEqual([
      expect.objectContaining({ cancel_at_period_end: true }),
      expect.objectContaining({
        cancel_at_period_end: false,
        scheduled_price_id: 'price_hobby',
        scheduled_change_date: '2026-08-01T00:00:00.000Z',
      }),
    ]);
  });
});

describe('D1 subscription cancellation', () => {
  const observed = {
    id: 'sub-1',
    price_id: 'price_pro',
    stripe_customer_id: 'cus_1',
    scheduled_price_id: 'price_hobby',
    scheduled_change_date: '2027-01-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
  };
  const remote = {
    id: observed.id,
    customer: observed.stripe_customer_id,
    status: 'active',
    schedule: 'sched_1',
    cancel_at_period_end: false,
    items: { data: [{ price: { id: observed.price_id }, current_period_end: 1798761600 }] },
  };

  function request(origin?: string) {
    return new NextRequest('http://localhost/api/subscriptions/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(origin && { origin }) },
      body: JSON.stringify({ reason: 'Too expensive' }),
    });
  }

  beforeEach(() => {
    vi.resetAllMocks();
    database.mockReturnValue({ prepare: () => ({ bind }), batch });
    verifyApiAuth.mockResolvedValue({ user: { id: 'user-1' } });
    batch
      .mockResolvedValueOnce([{ results: [observed] }])
      .mockResolvedValueOnce([{ results: [{ id: observed.id }] }, { results: [] }]);
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(remote as never);
    vi.mocked(stripe.subscriptionSchedules.retrieve).mockResolvedValue({
      id: 'sched_1',
      subscription: observed.id,
    } as never);
    vi.mocked(stripe.subscriptionSchedules.release).mockResolvedValue({
      id: 'sched_1',
      status: 'released',
      released_subscription: observed.id,
    } as never);
    vi.mocked(stripe.subscriptions.update).mockResolvedValue({
      ...remote,
      cancel_at_period_end: true,
      schedule: null,
    } as never);
  });

  test('releases the owned schedule, confirms Stripe and records the native cancellation', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        subscription_id: observed.id,
        cancel_at_period_end: true,
        current_period_end: 1798761600,
      },
    });
    expect(supabaseAdmin.auth.getUser).not.toHaveBeenCalled();
    expect(stripe.subscriptionSchedules.release).toHaveBeenCalledWith(
      'sched_1',
      { preserve_cancel_date: true },
      { idempotencyKey: 'cancel-plan-schedule:sched_1' }
    );
    expect(batch.mock.invocationCallOrder[1]).toBeGreaterThan(
      vi.mocked(stripe.subscriptions.update).mock.invocationCallOrder[0]
    );
    expect(bind).toHaveBeenCalledWith(
      'Too expensive',
      expect.any(String),
      observed.id,
      'user-1',
      observed.updated_at,
      'Too expensive',
      'Too expensive'
    );
  });

  test('leaves provider state untouched for a different Stripe customer', async () => {
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({
      ...remote,
      customer: 'cus_other',
    } as never);
    expect((await POST(request())).status).toBe(409);
    expect(stripe.subscriptionSchedules.release).not.toHaveBeenCalled();
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(batch).toHaveBeenCalledOnce();
  });

  test('cancels a price_data subscription whose Stripe price differs from the canonical D1 price', async () => {
    // Regional and rescue checkouts create inline price_data: Stripe stores a throwaway price id
    // while D1 keeps the canonical plan price resolved from metadata.plan_key.
    batch
      .mockReset()
      .mockResolvedValueOnce([{ results: [{ ...observed, price_id: STRIPE_PRICES.PRO_MONTHLY }] }])
      .mockResolvedValueOnce([{ results: [{ id: observed.id }] }, { results: [] }]);
    const throwaway = {
      ...remote,
      metadata: { plan_key: 'pro' },
      items: {
        data: [
          {
            price: { id: 'price_throwaway_inline' },
            current_period_start: 1796083200,
            current_period_end: 1798761600,
          },
        ],
      },
    };
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(throwaway as never);
    vi.mocked(stripe.subscriptions.update).mockResolvedValue({
      ...throwaway,
      cancel_at_period_end: true,
      schedule: null,
    } as never);
    expect((await POST(request())).status).toBe(200);
  });

  test('keeps a concurrently replaced schedule in D1', async () => {
    batch
      .mockReset()
      .mockResolvedValueOnce([{ results: [observed] }])
      .mockResolvedValueOnce([{ results: [] }, { results: [] }]);
    expect((await POST(request())).status).toBe(409);
  });
});
