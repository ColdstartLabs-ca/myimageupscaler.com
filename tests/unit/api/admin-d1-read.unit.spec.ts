import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  verify: vi.fn(),
  from: vi.fn(),
}));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: mocks.context }));
vi.mock('@/lib/middleware/auth', () => ({ verifyApiAuth: mocks.verify }));
vi.mock('@server/supabase/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));

import { GET } from '@app/api/admin/stats/route';

it('authorizes the verified identity and aggregates stats from D1 without a legacy read', async () => {
  const bind = vi.fn().mockReturnValue('owner lookup');
  const prepare = vi.fn().mockReturnValue({ bind });
  const stats = {
    totalUsers: 12,
    activeSubscriptions: 3,
    totalCreditsIssued: 80,
    totalCreditsUsed: 50,
  };
  const batch = vi
    .fn()
    .mockResolvedValueOnce([{ results: [{ role: 'user' }] }])
    .mockResolvedValueOnce([{ results: [{ role: 'admin' }] }])
    .mockResolvedValueOnce([{ results: [stats] }]);
  mocks.context.mockReturnValue({ env: { ACCOUNT_READS_ON_D1: '1', APP_DB: { prepare, batch } } });
  mocks.verify.mockResolvedValueOnce({ user: { id: 'actual-user' } });
  mocks.verify.mockResolvedValueOnce({ user: { id: 'actual-admin' } });
  const request = () =>
    new NextRequest('https://preview.example.test/api/admin/stats', {
      headers: { 'X-User-Id': 'forged' },
    });
  expect((await GET(request()))?.status).toBe(403);
  const response = await GET(request());
  expect(response?.status).toBe(200);
  expect(await response?.json()).toEqual({ success: true, data: stats });
  expect(bind.mock.calls).toEqual([['actual-user'], ['actual-admin']]);
  expect(mocks.from).not.toHaveBeenCalled();
});
