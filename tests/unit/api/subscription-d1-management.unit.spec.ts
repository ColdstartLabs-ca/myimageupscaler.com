import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST as preview } from '@app/api/subscription/preview-change/route';
import { POST as cancel } from '@app/api/subscription/cancel-scheduled/route';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { verifyApiAuth } from '@/lib/middleware/auth';
import { STRIPE_PRICES } from '@shared/config/stripe';

vi.mock('@server/cloudflare/account-database', () => ({ configuredApplicationDatabase: vi.fn() }));
vi.mock('@/lib/middleware/auth', () => ({ verifyApiAuth: vi.fn() }));
vi.mock('@server/supabase/supabaseAdmin', () => ({
  supabaseAdmin: new Proxy(
    {},
    {
      get: () => {
        throw new Error('Legacy account access in D1 path');
      },
    }
  ),
}));

const userId = '68333333-3333-4333-8333-333333333333';
const date = '2026-12-10T00:00:00.000Z';
const subscription = {
  id: 'sub_fixture',
  price_id: STRIPE_PRICES.PRO_MONTHLY,
  scheduled_price_id: STRIPE_PRICES.HOBBY_MONTHLY,
  scheduled_change_date: date,
};
const request = (path: string, body?: object) =>
  new NextRequest('http://localhost:3000' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
const bind = vi.fn();
const prepare = vi.fn(() => ({ bind }));
const batch = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(configuredApplicationDatabase).mockReturnValue({ prepare, batch });
  vi.mocked(verifyApiAuth).mockResolvedValue({ user: { id: userId } });
});

it('reads the native owner’s current plan and previews a downgrade without clearing the schedule', async () => {
  batch
    .mockResolvedValueOnce([{ results: [subscription] }])
    .mockResolvedValueOnce([
      { results: [{ stripe_customer_id: 'cus_fixture', subscription_tier: 'pro' }] },
    ]);
  const response = await preview(
    request('/api/subscription/preview-change', {
      targetPriceId: STRIPE_PRICES.HOBBY_MONTHLY,
    })
  );
  expect(response.status).toBe(200);
  const { data } = await response.json();
  expect(data.is_downgrade).toBe(true);
  expect(data.proration.amount_due).toBe(0);
  expect(bind).toHaveBeenCalledWith(userId);
  expect(batch).toHaveBeenCalledTimes(2);
});

it('clears only the observed schedule and reports a concurrent replacement', async () => {
  batch
    .mockResolvedValueOnce([{ results: [subscription] }])
    .mockResolvedValueOnce([
      { results: [] },
      { results: [{ scheduled_price_id: STRIPE_PRICES.STARTER_MONTHLY }] },
    ]);
  const response = await cancel(request('/api/subscription/cancel-scheduled'));
  expect(response.status).toBe(409);
  expect(bind).toHaveBeenCalledWith(
    expect.any(String),
    subscription.id,
    userId,
    subscription.scheduled_price_id,
    date
  );
});
