import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { runD1AutoTopUp, database } = vi.hoisted(() => ({
  runD1AutoTopUp: vi.fn(),
  database: { prepare: vi.fn(), batch: vi.fn() },
}));
vi.mock('@server/cloudflare/auto-top-up-cron', () => ({ runD1AutoTopUp }));
vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => database,
}));
vi.mock('@shared/config/env', async importOriginal => {
  const actual = await importOriginal<typeof import('@shared/config/env')>();
  return { ...actual, serverEnv: { ...actual.serverEnv, CRON_SECRET: 'cron-test' } };
});

import { POST } from '@app/api/cron/auto-top-up/route';

describe('auto top-up cron', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runD1AutoTopUp.mockResolvedValue({ scanned: 1, claimed: 1, paymentPending: 1, failed: 0 });
  });

  test('requires cron authentication and bounds the batch size', async () => {
    expect(
      (await POST(new NextRequest('http://localhost/api/cron/auto-top-up', { method: 'POST' })))
        .status
    ).toBe(401);
    const response = await POST(
      new NextRequest('http://localhost/api/cron/auto-top-up?limit=999', {
        method: 'POST',
        headers: { 'x-cron-secret': 'cron-test' },
      })
    );
    expect(response.status).toBe(200);
    expect(runD1AutoTopUp).toHaveBeenCalledWith(database, 100);
  });
});
