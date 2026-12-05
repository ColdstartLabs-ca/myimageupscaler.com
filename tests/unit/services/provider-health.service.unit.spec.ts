import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getProviderAvailability: vi.fn(),
  claimProviderHealthAlert: vi.fn(),
  releaseProviderHealthAlert: vi.fn(),
}));

vi.mock('@server/cloudflare/credit-authority-binding', () => ({
  configuredCreditAuthority: () => ({
    authority: {
      getProviderAvailability: mocks.getProviderAvailability,
      claimProviderHealthAlert: mocks.claimProviderHealthAlert,
      releaseProviderHealthAlert: mocks.releaseProviderHealthAlert,
    },
    env: {},
  }),
}));

import {
  PROCESSING_FAILURE_ALERT_POLICY,
  providerHealthService,
} from '@server/services/provider-health.service';

describe('providerHealthService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should expose shared circuit availability', async () => {
    mocks.getProviderAvailability.mockResolvedValue({
      available: false,
      status: 'open',
      retryAt: '2026-07-26T20:00:00Z',
    });

    await expect(providerHealthService.getAvailability()).resolves.toEqual({
      available: false,
      status: 'open',
      retryAt: new Date('2026-07-26T20:00:00Z'),
    });
    expect(mocks.getProviderAvailability).toHaveBeenCalledWith('image-processing');
  });

  it('should report a closed circuit without a retry time', async () => {
    mocks.getProviderAvailability.mockResolvedValue({
      available: true,
      status: 'closed',
      retryAt: null,
    });

    await expect(providerHealthService.getAvailability()).resolves.toEqual({
      available: true,
      status: 'closed',
      retryAt: null,
    });
  });

  it('should atomically claim a PRD rolling-window alert', async () => {
    mocks.claimProviderHealthAlert.mockResolvedValue([
      {
        should_alert: true,
        severity: 'critical',
        attempts: 10,
        failures: 6,
        failure_ratio: '0.6',
        baseline_ratio: '0.02',
        billing_failures: 2,
        circuit_status: 'open',
        retry_at: '2026-07-26T20:00:00Z',
      },
    ]);

    await expect(providerHealthService.claimAlert()).resolves.toEqual({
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
    expect(mocks.claimProviderHealthAlert).toHaveBeenCalledWith(
      'image-processing',
      PROCESSING_FAILURE_ALERT_POLICY
    );
    expect(PROCESSING_FAILURE_ALERT_POLICY).toEqual({
      windowMinutes: 15,
      minimumAttempts: 20,
      warningRatio: 0.05,
      criticalRatio: 0.1,
      criticalBaselineMultiplier: 3,
      alertCooldownMinutes: 30,
    });
  });

  it('should return no snapshot when the authority has no alert row', async () => {
    mocks.claimProviderHealthAlert.mockResolvedValue(null);

    await expect(providerHealthService.claimAlert()).resolves.toBeNull();
  });

  it('should release a failed alert claim through the authority', async () => {
    mocks.releaseProviderHealthAlert.mockResolvedValue(undefined);

    await providerHealthService.releaseAlertClaim();

    expect(mocks.releaseProviderHealthAlert).toHaveBeenCalledWith('image-processing');
  });
});
