import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  from: vi.fn(),
  analyze: vi.fn(),
}));

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: mocks.context }));
vi.mock('@server/supabase/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@shared/config/env', () => ({ serverEnv: { ENV: 'production' }, clientEnv: {} }));
vi.mock('@server/monitoring/logger', () => ({
  createLogger: () => ({ error: vi.fn(), flush: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));
vi.mock('@server/services/llm-image-analyzer', () => ({
  LLMImageAnalyzer: vi.fn(function () {
    return { analyze: mocks.analyze };
  }),
}));

import { POST } from '@app/api/analyze-image/route';

it('preserves the active-plan requirement while reading the owner entitlement from D1', async () => {
  const bind = vi.fn().mockReturnValue('query');
  const prepare = vi.fn().mockReturnValue({ bind });
  const paid = {
    subscription_status: 'active',
    subscription_tier: 'hobby',
    purchased_credits_balance: 0,
  };
  const batch = vi
    .fn()
    .mockResolvedValueOnce([{ results: [paid] }])
    .mockResolvedValueOnce([{ results: [{ ...paid, subscription_status: 'trialing' }] }]);
  mocks.context.mockReturnValue({ env: { ACCOUNT_READS_ON_D1: '1', APP_DB: { prepare, batch } } });
  mocks.analyze.mockResolvedValue({
    issues: [],
    contentType: 'photo',
    recommendedModel: 'real-esrgan',
    reason: 'fixture',
    confidence: 0.8,
    alternatives: [],
    provider: 'fallback',
  });
  const request = () =>
    new NextRequest('https://preview.example.test/api/analyze-image', {
      method: 'POST',
      headers: { 'X-User-Id': 'owner' },
      body: JSON.stringify({ imageData: 'QUFB'.repeat(100) }),
    });
  expect((await POST(request())).status).toBe(200);
  expect((await POST(request())).status).toBe(403);
  expect(mocks.analyze).toHaveBeenCalledOnce();
  expect(bind.mock.calls).toEqual([['owner'], ['owner']]);
  expect(mocks.from).not.toHaveBeenCalled();
});
