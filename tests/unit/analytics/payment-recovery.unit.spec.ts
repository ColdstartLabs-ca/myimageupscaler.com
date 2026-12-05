import { beforeEach, describe, expect, it, vi } from 'vitest';

const { trackServerEvent, cloudflareContext } = vi.hoisted(() => ({
  trackServerEvent: vi.fn(),
  cloudflareContext: vi.fn(),
}));

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: cloudflareContext }));
vi.mock('@server/analytics', () => ({ trackServerEvent }));
vi.mock('@shared/config/env', () => ({
  serverEnv: { ENV: 'production', AMPLITUDE_API_KEY: 'test-amplitude-key' },
}));

import { recordPaymentFailure, trackPaymentRecovered } from '@server/analytics/paymentRecovery';

function useDatabase(...batchResults: Array<Array<Record<string, unknown>>>) {
  const bind = vi.fn().mockReturnValue('query');
  const prepare = vi.fn().mockReturnValue({ bind });
  const batch = vi.fn();
  for (const results of batchResults) batch.mockResolvedValueOnce([{ results }]);
  batch.mockResolvedValue([{ results: [] }]);
  cloudflareContext.mockReturnValue({ env: { APP_DB: { prepare, batch } } });
  return { bind, prepare, batch };
}

describe('payment recovery correlation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    trackServerEvent.mockResolvedValue(true);
  });

  it('persists a bounded failure record with stable source identity', async () => {
    const { bind, prepare } = useDatabase();

    await recordPaymentFailure({
      failureObjectId: 'pi_failed_1',
      userId: 'user_1',
      purchaseType: 'credit_pack',
      amountCents: 499.9,
      currency: ' USD ',
      failureType: 'Card Declined',
      recoveryChannel: 'email retry',
    });

    expect(prepare).toHaveBeenCalledWith(
      expect.stringContaining('ON CONFLICT(failure_object_id) DO NOTHING')
    );
    expect(bind).toHaveBeenCalledWith(
      'pi_failed_1',
      'user_1',
      'credit_pack',
      499,
      'usd',
      'card_declined',
      'email_retry'
    );
  });

  it('emits payment_recovered with the original failure and marks it once', async () => {
    const { bind } = useDatabase([
      {
        failure_object_id: 'in_failed_1',
        purchase_type: 'subscription',
        failure_type: 'card_declined',
        recovery_channel: 'invoice_retry',
      },
    ]);

    await expect(
      trackPaymentRecovered({
        userId: 'user_1',
        candidateFailureObjectIds: ['in_failed_1', 'pi_failed_1', 'in_failed_1'],
        sourceObjectId: 'in_recovered_1',
        purchaseType: 'subscription',
        amountCents: 1900,
        currency: 'USD',
        recoveryChannel: 'invoice_retry',
      })
    ).resolves.toBe(true);

    expect(bind).toHaveBeenNthCalledWith(1, 'user_1', 'in_failed_1', 'pi_failed_1');
    expect(trackServerEvent).toHaveBeenCalledWith(
      'payment_recovered',
      expect.objectContaining({
        sourceObjectId: 'in_recovered_1',
        originalFailureObjectId: 'in_failed_1',
        currency: 'usd',
      }),
      expect.objectContaining({
        sourceObjectId: 'in_failed_1',
        lifecycleAction: 'payment_recovered',
        deduplicate: true,
      })
    );
    expect(bind).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      'in_recovered_1',
      'in_failed_1',
      'user_1'
    );
  });

  it('records and closes an owner-scoped correlation through D1', async () => {
    const bind = vi.fn().mockReturnValue('query');
    const prepare = vi.fn().mockReturnValue({ bind });
    const batch = vi
      .fn()
      .mockResolvedValueOnce([{ results: [] }])
      .mockResolvedValueOnce([
        {
          results: [
            {
              failure_object_id: 'pi_pending',
              purchase_type: 'credit_pack',
              failure_type: 'card_declined',
              recovery_channel: 'checkout_retry',
            },
          ],
        },
      ])
      .mockResolvedValueOnce([{ results: [] }]);
    cloudflareContext.mockReturnValue({
      env: { APP_DB: { prepare, batch } },
    });

    await recordPaymentFailure({
      failureObjectId: 'pi_pending',
      userId: 'owner',
      purchaseType: 'credit_pack',
      amountCents: 500,
      currency: 'USD',
      failureType: 'Card Declined',
      recoveryChannel: 'checkout_retry',
    });
    await expect(
      trackPaymentRecovered({
        userId: 'owner',
        candidateFailureObjectIds: ['pi_pending', 'pi_pending'],
        sourceObjectId: 'pi_settled',
        purchaseType: 'credit_pack',
        amountCents: 500,
        currency: 'USD',
        recoveryChannel: 'checkout_retry',
      })
    ).resolves.toBe(true);
    expect(prepare).toHaveBeenCalledWith(
      expect.stringContaining('ON CONFLICT(failure_object_id) DO NOTHING')
    );
    expect(bind).toHaveBeenNthCalledWith(2, 'owner', 'pi_pending');
    expect(bind).toHaveBeenNthCalledWith(
      3,
      expect.any(String),
      'pi_settled',
      'pi_pending',
      'owner'
    );
  });

  it('does not emit recovery without an open failure record', async () => {
    useDatabase([]);

    await expect(
      trackPaymentRecovered({
        userId: 'user_1',
        candidateFailureObjectIds: ['pi_unknown'],
        sourceObjectId: 'pi_success',
        purchaseType: 'credit_pack',
        amountCents: 499,
        currency: 'usd',
        recoveryChannel: 'retry',
      })
    ).resolves.toBe(false);
    expect(trackServerEvent).not.toHaveBeenCalled();
  });
});
