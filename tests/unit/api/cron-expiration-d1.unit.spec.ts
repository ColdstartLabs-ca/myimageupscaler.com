import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@app/api/cron/check-expirations/route';
import { getCloudflareContext } from '@opennextjs/cloudflare';

const { batch, bind, from, retrieve } = vi.hoisted(() => ({
  batch: vi.fn(),
  bind: vi.fn(),
  from: vi.fn(),
  retrieve: vi.fn(),
}));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: vi.fn() }));
vi.mock('@server/stripe/config', () => ({ stripe: { subscriptions: { retrieve } } }));
vi.mock('@server/supabase/supabaseAdmin', () => ({ supabaseAdmin: { from } }));
vi.mock('@shared/config/env', async importOriginal => {
  const actual = await importOriginal<typeof import('@shared/config/env')>();
  return { ...actual, serverEnv: { ...actual.serverEnv, CRON_SECRET: 'fixture-cron-secret' } };
});
vi.mock('@server/services/stripe-webhook-event-processor', () => ({}));

const subscription = {
  id: 'sub_fixture',
  user_id: 'owner',
  stripe_customer_id: 'cus_owner',
  updated_at: '2026-10-29T15:00:00.000Z',
  current_period_end: '2026-11-29T15:00:00.000Z',
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getCloudflareContext).mockReturnValue({
    env: {
      SUBSCRIPTION_EXPIRATION_ON_D1: '1',
      APP_DB: { prepare: () => ({ bind }), batch },
    },
  } as unknown as ReturnType<typeof getCloudflareContext>);
});

it('writes valid item-level dates with an observed-state guard and records the D1 run', async () => {
  batch
    .mockResolvedValueOnce([{ results: [] }])
    .mockResolvedValueOnce([{ results: [subscription] }])
    .mockResolvedValueOnce([{ results: [{ id: subscription.id }] }, { results: [] }])
    .mockResolvedValueOnce([{ results: [] }]);
  retrieve.mockResolvedValue({
    id: 'sub_fixture',
    customer: 'cus_owner',
    status: 'active',
    cancel_at_period_end: false,
    items: { data: [{ current_period_start: 1_801_250_000, current_period_end: 1_804_000_000 }] },
  });
  const response = await POST(
    new NextRequest('https://example.test/api/cron/check-expirations', {
      method: 'POST',
      headers: { 'x-cron-secret': 'fixture-cron-secret' },
    })
  );

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ processed: 1, fixed: 1 });
  expect(retrieve).toHaveBeenCalledExactlyOnceWith(subscription.id);
  expect(bind.mock.calls.flat()).toEqual(
    expect.arrayContaining([
      subscription.id,
      subscription.updated_at,
      subscription.current_period_end,
      new Date(1_804_000_000_000).toISOString(),
    ])
  );
  expect(from).not.toHaveBeenCalled();
});
