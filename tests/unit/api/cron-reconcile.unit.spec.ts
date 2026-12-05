/**
 * Unit Tests: Cron Reconcile Route
 *
 * The reconciliation cron authenticates the caller and delegates the Stripe versus D1
 * comparison to runD1SubscriptionReconciliation.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  reconcile: vi.fn(),
  database: { prepare: vi.fn(), batch: vi.fn() },
}));

vi.mock('@shared/config/env', () => ({
  serverEnv: {
    CRON_SECRET: 'test-cron-secret',
  },
}));
vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => mocks.database,
}));
vi.mock('@server/cloudflare/subscription-reconciliation', () => ({
  runD1SubscriptionReconciliation: mocks.reconcile,
}));

import { POST } from '@app/api/cron/reconcile/route';

function request(headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/cron/reconcile', { method: 'POST', headers });
}

describe('POST /api/cron/reconcile', () => {
  let consoleSpy: {
    log: ReturnType<typeof vi.spyOn>;
    error: ReturnType<typeof vi.spyOn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
    };
  });

  afterEach(() => {
    Object.values(consoleSpy).forEach(spy => spy.mockRestore());
  });

  describe('Authentication', () => {
    it('should reject requests without valid CRON_SECRET', async () => {
      const response = await POST(request({ 'x-cron-secret': 'invalid_secret' }));
      const body = await response.json();

      expect(response.status).toBe(401);
      expect(body.error).toBe('Unauthorized');
      expect(consoleSpy.error).toHaveBeenCalledWith(
        'Unauthorized cron request - invalid CRON_SECRET'
      );
      expect(mocks.reconcile).not.toHaveBeenCalled();
    });

    it('should return 401 when x-cron-secret header is missing', async () => {
      const response = await POST(request());

      expect(response.status).toBe(401);
      expect(mocks.reconcile).not.toHaveBeenCalled();
    });
  });

  describe('Reconciliation', () => {
    it('returns the D1 reconciliation report for an authenticated caller', async () => {
      const report = {
        processed: 3,
        discrepancies: 1,
        fixed: 1,
        issues: [{ subId: 'sub_1', userId: 'user_1', issue: 'status drift', action: 'updated' }],
      };
      mocks.reconcile.mockResolvedValue(report);

      const response = await POST(request({ 'x-cron-secret': 'test-cron-secret' }));

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(report);
      expect(mocks.reconcile).toHaveBeenCalledWith(mocks.database);
    });

    it('reports a failed run as a 500 with an empty result', async () => {
      mocks.reconcile.mockRejectedValue(new Error('Stripe unavailable'));

      const response = await POST(request({ 'x-cron-secret': 'test-cron-secret' }));

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        error: 'Stripe unavailable',
        processed: 0,
        discrepancies: 0,
        fixed: 0,
        issues: [],
      });
    });
  });
});
