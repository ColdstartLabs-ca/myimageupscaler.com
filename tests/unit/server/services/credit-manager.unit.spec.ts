import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCloudflareContext: vi.fn(),
  queueLowCreditAlert: vi.fn(),
}));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: mocks.getCloudflareContext,
}));
vi.mock('@server/services/email-lifecycle.service', () => ({
  getEmailLifecycleService: () => ({ queueLowCreditAlert: mocks.queueLowCreditAlert }),
}));

import { CreditManager } from '@server/services/replicate/utils/credit-manager';

describe('CreditManager durable reservations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCloudflareContext.mockReturnValue({ env: {} });
    mocks.queueLowCreditAlert.mockResolvedValue(undefined);
  });

  it('claims, releases and settles Cloudflare delivery using the existing capability contract', async () => {
    const claimAsyncDelivery = vi.fn().mockResolvedValue({
      outcome: 'available',
      output_url: 'https://fixture.replicate.delivery/image.webp',
      output_mime_type: 'image/webp',
      output_expires_at: '2026-12-04T00:00:00.000Z',
      lease_token: 'lease',
    });
    const acknowledgeAsyncDelivery = vi.fn().mockResolvedValue({ outcome: 'acknowledged' });
    const releaseAsyncDelivery = vi.fn().mockResolvedValue(true);
    const getByName = vi.fn().mockReturnValue({
      claimAsyncDelivery,
      acknowledgeAsyncDelivery,
      releaseAsyncDelivery,
    });
    mocks.getCloudflareContext.mockReturnValue({
      env: { CREDIT_AUTHORITY_NAME: 'preview-billing', CREDIT_AUTHORITY: { getByName } },
    });
    const manager = new CreditManager();
    const deliverable = await manager.retrieveDeliverableOutput('owner', 'job', 'secret-token');
    expect(deliverable).toEqual({
      imageUrl: 'https://fixture.replicate.delivery/image.webp',
      mimeType: 'image/webp',
      expiresAt: '2026-12-04T00:00:00.000Z',
      leaseToken: 'lease',
    });
    const expectedHash = '930bbdc51b6aed5c2a5678fd6e28dee7a05e8a4b643cfc0b4427c3efb86c0d94';
    expect(claimAsyncDelivery).toHaveBeenCalledWith('owner', 'job', expectedHash);
    await expect(
      manager.releaseDeliverableOutput('owner', 'job', 'secret-token', 'lease')
    ).resolves.toBe(true);
    await expect(
      manager.acknowledgeReceipt('owner', 'job', {
        imageUrl: deliverable!.imageUrl,
        mimeType: deliverable!.mimeType,
        expiresAt: deliverable!.expiresAt,
        deliveryToken: 'secret-token',
        leaseToken: 'lease',
      })
    ).resolves.toBe(true);
    expect(releaseAsyncDelivery).toHaveBeenCalledWith('owner', 'job', expectedHash, 'lease');
    expect(acknowledgeAsyncDelivery).toHaveBeenCalledWith('owner', 'job', expectedHash, 'lease', {
      url: deliverable!.imageUrl,
      mimeType: 'image/webp',
      expiresAt: deliverable!.expiresAt,
    });
    expect(getByName).toHaveBeenCalledWith('preview-billing');
  });

  it('returns no output for a capability miss', async () => {
    const claimAsyncDelivery = vi.fn().mockResolvedValue({ outcome: 'not_found' });
    mocks.getCloudflareContext.mockReturnValue({
      env: {
        CREDIT_AUTHORITY_NAME: 'preview-billing',
        CREDIT_AUTHORITY: { getByName: () => ({ claimAsyncDelivery }) },
      },
    });
    await expect(
      new CreditManager().retrieveDeliverableOutput('owner', 'job', 'token')
    ).resolves.toBeNull();
    expect(claimAsyncDelivery).toHaveBeenCalledOnce();
  });

  it('uses the Durable Object for background removal debits', async () => {
    const consumeCredits = vi.fn().mockResolvedValue({
      new_total_balance: 3,
      consumed_subscription: 1,
      consumed_purchased: 0,
    });
    mocks.getCloudflareContext.mockReturnValue({
      env: {
        CREDIT_AUTHORITY_NAME: 'billing',
        CREDIT_AUTHORITY: { getByName: () => ({ consumeCredits }) },
      },
    });
    const jobId = '11111111-1111-4111-8111-111111111111';
    const result = await new CreditManager().deductCredits('owner', 1, 'bg-removal', jobId);
    expect(result).toEqual({
      amount: 1,
      newBalance: 3,
      jobId,
      subscriptionAmount: 1,
      purchasedAmount: 0,
    });
    expect(consumeCredits).toHaveBeenCalledWith(
      'owner',
      1,
      jobId,
      expect.stringContaining('bg-removal')
    );
    expect(mocks.queueLowCreditAlert).toHaveBeenCalledWith({
      userId: 'owner',
      creditsRemaining: 3,
      reason: 'low',
    });
  });

  function useAuthority(methods: Record<string, unknown>) {
    mocks.getCloudflareContext.mockReturnValue({
      env: {
        CREDIT_AUTHORITY_NAME: 'billing',
        CREDIT_AUTHORITY: { getByName: () => methods },
      },
    });
  }

  it('atomically debits against the caller-owned job reservation', async () => {
    const consumeCredits = vi.fn().mockResolvedValue({
      new_total_balance: 4,
      consumed_subscription: 1,
      consumed_purchased: 0,
    });
    useAuthority({ consumeCredits });

    const result = await new CreditManager().deductCredits(
      'user-1',
      1,
      'Replicate',
      '11111111-1111-4111-8111-111111111111'
    );

    expect(consumeCredits).toHaveBeenCalledWith(
      'user-1',
      1,
      '11111111-1111-4111-8111-111111111111',
      'Image processing via Replicate (1 credits)'
    );
    expect(result.jobId).toBe('11111111-1111-4111-8111-111111111111');
    expect(result.newBalance).toBe(4);
  });

  it('turns an insufficient balance into a typed error with the available credits', async () => {
    useAuthority({
      consumeCredits: vi
        .fn()
        .mockRejectedValue(new Error('Insufficient credits. Required: 5, Available: 2')),
    });

    await expect(new CreditManager().deductCredits('user-1', 5)).rejects.toMatchObject({
      name: 'InsufficientCreditsError',
      availableCredits: 2,
    });
    expect(mocks.queueLowCreditAlert).toHaveBeenCalledWith({
      userId: 'user-1',
      creditsRemaining: 2,
      requiredCredits: 5,
      reason: 'insufficient',
    });
  });

  it('wraps any other credit authority failure', async () => {
    useAuthority({ consumeCredits: vi.fn().mockRejectedValue(new Error('storage down')) });

    await expect(new CreditManager().deductCredits('user-1', 1)).rejects.toThrow(
      'Failed to deduct credits: storage down'
    );
  });

  it('keeps no durable output for synchronous reservations', async () => {
    const manager = new CreditManager();

    await expect(
      manager.recordDeliverableOutput('user-1', '11111111-1111-4111-8111-111111111111', {
        imageUrl: 'https://output.test/image.png',
        mimeType: 'image/png',
        deliveryTokenHash: 'hash-123',
      })
    ).resolves.toBe(false);
    await expect(
      manager.acknowledgeReceipt('user-1', 'job', {
        imageUrl: 'https://output.test/image.png',
        deliveryToken: 'secret-token',
      })
    ).resolves.toBe(false);
    await expect(manager.releaseDeliverableOutput('user-1', 'job', 'secret-token')).resolves.toBe(
      true
    );
  });

  it('reports a busy delivery lease with a retry delay', async () => {
    useAuthority({
      claimAsyncDelivery: vi.fn().mockResolvedValue({ outcome: 'busy', retry_at: undefined }),
    });

    await expect(
      new CreditManager().retrieveDeliverableOutput('user-1', 'job', 'secret-token')
    ).rejects.toMatchObject({ name: 'AsyncDeliveryBusyError', retryAfter: 5 });
  });

  it('has nothing to sweep because the credit authority admits async rows only', async () => {
    await expect(new CreditManager().reconcileStaleReservations(600, 100)).resolves.toEqual({
      refundedCount: 0,
      quarantinedCount: 0,
    });
  });

  it('refunds from server-owned reservation state rather than caller pool hints', async () => {
    const refundReservation = vi.fn().mockResolvedValue(true);
    useAuthority({ refundReservation });

    await expect(
      new CreditManager().refundReservation('user-1', {
        amount: 99,
        jobId: '11111111-1111-4111-8111-111111111111',
        subscriptionAmount: 99,
        purchasedAmount: 0,
      })
    ).resolves.toBe(true);

    expect(refundReservation).toHaveBeenCalledWith(
      'user-1',
      '11111111-1111-4111-8111-111111111111',
      'Credit refund for failed processing'
    );
  });

  it('reports when a reservation refund did not transition any processing row', async () => {
    useAuthority({ refundReservation: vi.fn().mockResolvedValue(false) });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      new CreditManager().refundReservation('user-1', {
        amount: 1,
        jobId: '11111111-1111-4111-8111-111111111111',
        subscriptionAmount: 1,
        purchasedAmount: 0,
      })
    ).resolves.toBe(false);
    error.mockRestore();
  });

  it('returns false instead of throwing when the refund call fails', async () => {
    useAuthority({ refundReservation: vi.fn().mockRejectedValue(new Error('unavailable')) });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      new CreditManager().refundReservation('user-1', {
        amount: 1,
        jobId: 'job',
        subscriptionAmount: 1,
        purchasedAmount: 0,
      })
    ).resolves.toBe(false);
    error.mockRestore();
  });
});
