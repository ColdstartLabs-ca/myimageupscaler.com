import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  from: vi.fn(),
}));

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: mocks.context }));
vi.mock('@server/supabase/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));

vi.mock('@server/monitoring/logger', () => ({
  createLogger: () => ({ error: vi.fn(), flush: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));
vi.mock('@shared/config/env', () => ({ serverEnv: { ENV: 'test' }, clientEnv: {} }));

import { GET } from '@app/api/models/route';

it('uses the D1 purchased credit projection for the authenticated account model access', async () => {
  const row = {
    subscription_status: null,
    subscription_tier: null,
    purchased_credits_balance: 8,
    subscription_credits_balance: 0,
  };
  const bind = vi.fn().mockReturnValue('owner query');
  const batch = vi.fn().mockResolvedValue([{ results: [row] }]);
  const prepare = vi.fn().mockReturnValue({ bind });
  mocks.context.mockReturnValue({
    env: { ACCOUNT_READS_ON_D1: '1', APP_DB: { batch, prepare } },
  });
  const response = await GET(
    new NextRequest('https://preview.example.test/api/models', {
      headers: { 'X-User-Id': 'owner' },
    })
  );

  expect(response.status).toBe(200);
  expect((await response.json()).userTier).not.toBe('free');
  expect(prepare).toHaveBeenCalledWith(expect.stringContaining('credit_balance_projection'));
  expect(bind).toHaveBeenCalledWith('owner');
  expect(mocks.from).not.toHaveBeenCalled();
});
