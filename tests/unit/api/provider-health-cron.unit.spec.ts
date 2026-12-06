import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  env: { CRON_SECRET: 'cron-secret', PROVIDER_ALERT_EMAIL: 'alerts@example.com' },
  reconcileDue: vi.fn(),
  claimAlert: vi.fn(),
  releaseAlertClaim: vi.fn(),
  reconcileStaleReservations: vi.fn(),
  send: vi.fn(),
  loggerError: vi.fn(),
  flush: vi.fn(),
}));

vi.mock('@server/services/async-upscale.service', () => ({
  asyncUpscaleService: { reconcileDue: mocks.reconcileDue },
}));
vi.mock('@server/services/provider-health.service', () => ({
  providerHealthService: {
    claimAlert: mocks.claimAlert,
    releaseAlertClaim: mocks.releaseAlertClaim,
  },
}));
vi.mock('@server/services/replicate/utils/credit-manager', () => ({
  creditManager: {
    reconcileStaleReservations: mocks.reconcileStaleReservations,
  },
}));
vi.mock('@server/services/email.service', () => ({
  getEmailService: () => ({ send: mocks.send }),
}));
vi.mock('@server/monitoring/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    error: mocks.loggerError,
    flush: mocks.flush,
    info: vi.fn(),
    warn: vi.fn(),
  }),
}));
vi.mock('@shared/config/env', () => ({
  serverEnv: mocks.env,
}));

import { POST } from '@/app/api/cron/provider-health/route';

function request(secret = 'cron-secret'): NextRequest {
  return new NextRequest('https://example.com/api/cron/provider-health', {
    method: 'POST',
    headers: { 'x-cron-secret': secret },
  });
}

describe('POST /api/cron/provider-health', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.env.CRON_SECRET = 'cron-secret';
    mocks.reconcileDue.mockResolvedValue({
      processedCount: 0,
      failedCount: 0,
      remainingCount: 0,
      oldestDueAgeMs: null,
      failedJobIds: [],
    });
    mocks.send.mockResolvedValue({ success: true });
    mocks.reconcileStaleReservations.mockResolvedValue({ refundedCount: 0, quarantinedCount: 0 });
  });

  it('rejects an empty secret even when the Worker is missing its cron binding', async () => {
    mocks.env.CRON_SECRET = '';
    expect((await POST(request(''))).status).toBe(401);
    expect(mocks.reconcileDue).not.toHaveBeenCalled();
  });

  it('should page the admin when the PRD threshold is claimed', async () => {
    mocks.claimAlert.mockResolvedValue({
      shouldAlert: true,
      severity: 'critical',
      attempts: 10,
      failures: 6,
      failureRatio: 0.6,
      baselineRatio: 0.02,
      billingFailures: 2,
      circuitStatus: 'open',
      retryAt: new Date('2026-07-26T20:00:00Z'),
    });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.send).toHaveBeenCalledWith({
      to: 'alerts@example.com',
      type: 'transactional',
      template: 'provider-incident',
      data: {
        severity: 'critical',
        attempts: 10,
        failures: 6,
        failureRatioPercent: 60,
        baselineRatioPercent: 2,
        billingFailures: 2,
        circuitStatus: 'open',
      },
    });
    expect(mocks.loggerError).toHaveBeenCalledWith(
      'Provider failure-rate alert',
      expect.objectContaining({ failureRatio: 0.6, billingFailures: 2 })
    );
    expect(mocks.flush).toHaveBeenCalled();
    expect(mocks.reconcileDue).toHaveBeenCalledWith(20, 2);
    expect(mocks.reconcileStaleReservations).toHaveBeenCalledWith(10 * 60, 100);
  });

  it('runs stale reservation reconciliation only after cron authentication succeeds', async () => {
    const response = await POST(request('wrong'));

    expect(response.status).toBe(401);
    expect(mocks.claimAlert).not.toHaveBeenCalled();
    expect(mocks.reconcileStaleReservations).not.toHaveBeenCalled();
  });

  it('surfaces stale reservation reconciliation failure instead of reporting a healthy run', async () => {
    mocks.claimAlert.mockResolvedValue({
      shouldAlert: false,
      severity: null,
      attempts: 4,
      failures: 0,
      failureRatio: 0,
      baselineRatio: null,
      billingFailures: 0,
      circuitStatus: 'closed',
      retryAt: null,
    });
    mocks.reconcileStaleReservations.mockRejectedValue(new Error('db unavailable'));

    const response = await POST(request());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      alerted: false,
      error: 'Provider reconciliation incomplete',
    });
    expect(mocks.loggerError).toHaveBeenCalledWith(
      'Stale credit reservation reconciliation failed',
      expect.objectContaining({ error: 'db unavailable' })
    );
  });

  it('still attempts stale reservation reconciliation when provider health summary fails', async () => {
    mocks.claimAlert.mockResolvedValue(null);

    const response = await POST(request());

    expect(response.status).toBe(500);
    expect(mocks.reconcileStaleReservations).toHaveBeenCalledWith(10 * 60, 100);
  });

  it('should not send when volume or failure ratio is below threshold', async () => {
    mocks.claimAlert.mockResolvedValue({
      shouldAlert: false,
      severity: null,
      attempts: 4,
      failures: 3,
      failureRatio: 0.75,
      baselineRatio: null,
      billingFailures: 0,
      circuitStatus: 'closed',
      retryAt: null,
    });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('should reject an invalid cron secret', async () => {
    const response = await POST(request('wrong'));

    expect(response.status).toBe(401);
    expect(mocks.claimAlert).not.toHaveBeenCalled();
  });

  it('should release the alert claim when email delivery fails', async () => {
    mocks.claimAlert.mockResolvedValue({
      shouldAlert: true,
      severity: 'critical',
      attempts: 5,
      failures: 5,
      failureRatio: 1,
      baselineRatio: 0.02,
      billingFailures: 5,
      circuitStatus: 'open',
      retryAt: null,
    });
    mocks.send.mockRejectedValue(new Error('email provider unavailable'));

    const response = await POST(request());

    expect(response.status).toBe(500);
    expect(mocks.releaseAlertClaim).toHaveBeenCalledOnce();
  });
});
