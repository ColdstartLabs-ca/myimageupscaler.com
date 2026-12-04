import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST as portal } from '@app/api/portal/route';
import { POST as offer } from '@app/api/checkout/offer/route';
import { configuredAccountDatabase } from '@server/cloudflare/account-database';
import { verifyApiAuth } from '@/lib/middleware/auth';
import { STRIPE_PRICES } from '@shared/config/stripe';

vi.mock('@server/cloudflare/account-database', () => ({ configuredAccountDatabase: vi.fn() }));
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

const id = '68333333-3333-4333-8333-333333333333';
const request = (path: string, body?: object) =>
  new NextRequest('http://localhost:3000' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });

const bind = vi.fn();
const batch = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(configuredAccountDatabase).mockReturnValue({ prepare: () => ({ bind }), batch });
  vi.mocked(verifyApiAuth).mockResolvedValue({ user: { id } });
});

it('uses the verified D1 profile and accepts only a trusted return URL', async () => {
  batch.mockResolvedValue([{ results: [{ stripe_customer_id: 'cus_fixture' }] }]);
  const rejected = await portal(
    request('/api/portal', { returnUrl: 'https://foreign.example.test/' })
  );
  expect(rejected.status).toBe(400);
  expect(batch).not.toHaveBeenCalled();
  const response = await portal(request('/api/portal'));
  expect(response.status).toBe(200);
  expect(bind).toHaveBeenCalledWith(id);
  expect((await response.json()).success).toBe(true);
});

it('checks the native owner for a plan offer and preserves authentication denial', async () => {
  batch.mockResolvedValue([{ results: [{ id: 'sub_fixture' }] }]);
  const body = { priceId: STRIPE_PRICES.HOBBY_MONTHLY };
  expect((await offer(request('/api/checkout/offer', body))).status).toBe(409);
  expect(bind).toHaveBeenCalledWith(id);
  vi.mocked(verifyApiAuth).mockResolvedValue({
    error: NextResponse.json({ error: 'Invalid request origin' }, { status: 403 }),
  });
  expect((await offer(request('/api/checkout/offer', body))).status).toBe(403);
});
