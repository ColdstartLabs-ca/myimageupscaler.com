/**
 * Unit Tests: Cron Recover Webhooks Route
 *
 * Tests for the webhook recovery cron job that retries failed webhook events.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '@app/api/cron/recover-webhooks/route';
import { stripe } from '@server/stripe/config';
import {
  createSyncRun,
  completeSyncRun,
  processStripeEvent,
  isStripeNotFoundError,
} from '@server/services/subscription-sync.service';
import { serverEnv } from '@shared/config/env';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { beginWebhookRecovery } from '@app/api/webhooks/stripe/services/webhook-cutover.service';
import { D1WebhookEvents } from '@server/cloudflare/webhook-events.mjs';
import { processStripeWebhookEvent } from '@server/services/stripe-webhook-event-processor';

vi.mock('@server/cloudflare/account-database', () => ({ configuredApplicationDatabase: vi.fn() }));
vi.mock('@server/services/stripe-webhook-event-processor', () => ({
  extractPreviousPriceId: vi.fn(),
  processStripeWebhookEvent: vi.fn(),
}));
vi.mock('@app/api/webhooks/stripe/services/webhook-cutover.service', () => ({
  beginWebhookRecovery: vi.fn(),
}));

vi.mock('@shared/config/env', () => ({
  serverEnv: {
    CRON_SECRET: 'test-cron-secret',
  },
}));

vi.mock('@server/stripe/config', () => ({
  stripe: {
    events: {
      retrieve: vi.fn(),
    },
  },
}));

vi.mock('@server/services/subscription-sync.service', () => ({
  createSyncRun: vi.fn(),
  completeSyncRun: vi.fn(),
  processStripeEvent: vi.fn(),
  isStripeNotFoundError: vi.fn(),
}));

describe('POST /api/cron/recover-webhooks', () => {
  let consoleSpy: {
    log: ReturnType<typeof vi.spyOn>;
    error: ReturnType<typeof vi.spyOn>;
    warn: ReturnType<typeof vi.spyOn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(configuredApplicationDatabase).mockReturnValue({} as never);
    vi.mocked(beginWebhookRecovery).mockResolvedValue(undefined);
    consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    };

    vi.mocked(createSyncRun).mockResolvedValue('sync_test_123');
    vi.mocked(completeSyncRun).mockResolvedValue();
    vi.mocked(processStripeEvent).mockResolvedValue();
    vi.mocked(isStripeNotFoundError).mockReturnValue(false);
    vi.mocked(stripe.events.retrieve).mockImplementation(async eventId => ({
      id: eventId as string,
      type: 'customer.subscription.updated',
      data: { object: {} },
    }));
  });

  afterEach(() => {
    Object.values(consoleSpy).forEach(spy => spy.mockRestore());
  });

  it('dispatches the exact D1 recovery claim and records a completed sync run', async () => {
    const claim = {
      id: 'id-fixture',
      event_id: 'evt_fixture',
      event_type: 'payment_intent.succeeded',
      retry_count: 0,
      last_retry_at: '2026-12-04T12:00:00.000Z',
    };
    const event = { id: claim.event_id, type: claim.event_type, data: { object: {} } };
    const first = vi
      .fn()
      .mockResolvedValueOnce(claim)
      .mockResolvedValueOnce({ status: 'completed' })
      .mockResolvedValueOnce(null);
    const database = { prepare: () => ({ bind: () => ({ first }) }) } as never;
    vi.mocked(configuredApplicationDatabase).mockReturnValue(database);
    vi.mocked(stripe.events.retrieve).mockResolvedValue(event as never);
    vi.mocked(processStripeWebhookEvent).mockResolvedValue({ handled: true });

    const response = await POST(
      new NextRequest('http://localhost/api/cron/recover-webhooks', {
        method: 'POST',
        headers: { 'x-cron-secret': serverEnv.CRON_SECRET },
      })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ processed: 1, recovered: 1, unrecoverable: 0 });
    expect(processStripeWebhookEvent).toHaveBeenCalledWith(event);
    expect(processStripeEvent).not.toHaveBeenCalled();
    expect(completeSyncRun).toHaveBeenCalledWith(
      'sync_test_123',
      expect.objectContaining({ status: 'completed', recordsFixed: 1 }),
      database
    );
  });

  it('defers all receipt operations while the write fence is closed', async () => {
    vi.mocked(beginWebhookRecovery).mockResolvedValue('deferred');
    const response = await POST(
      new NextRequest('https://example.test/api/cron/recover-webhooks', {
        method: 'POST',
        headers: { 'x-cron-secret': serverEnv.CRON_SECRET },
      })
    );
    expect(await response.json()).toEqual({ success: true, deferred: true });
    expect(createSyncRun).not.toHaveBeenCalled();
    expect(stripe.events.retrieve).not.toHaveBeenCalled();
  });

  it('rejects an inbox replay when the cutover inbox is unavailable', async () => {
    const response = await POST(
      new NextRequest('https://example.test/api/cron/recover-webhooks?inboxEventId=evt_queued', {
        method: 'POST',
        headers: { 'x-cron-secret': serverEnv.CRON_SECRET },
      })
    );
    expect(response.status).toBe(409);
    expect(createSyncRun).not.toHaveBeenCalled();
  });

  it('leaves an inbox event queued when its processing fails', async () => {
    const event = { id: 'evt_bad', type: 'checkout.session.completed', data: { object: {} } };
    const claim = vi
      .spyOn(D1WebhookEvents.prototype, 'checkAndClaimEvent')
      .mockResolvedValue({ isNew: true });
    const failed = vi
      .spyOn(D1WebhookEvents.prototype, 'markEventFailed')
      .mockResolvedValue(undefined);
    const recoveryClaim = vi
      .spyOn(D1WebhookEvents.prototype, 'claimRecovery')
      .mockResolvedValue(null as never);
    const acknowledged = vi.fn();
    const queue = [event];
    const replayOne = vi.fn(async deliver => {
      const next = queue.shift();
      if (!next) return null;
      acknowledged(await deliver(next));
      return { eventId: next.id, receivedEpoch: 1 };
    });
    vi.mocked(beginWebhookRecovery).mockResolvedValue({
      inbox: { replayOne },
      finish: vi.fn(),
    } as never);
    vi.mocked(processStripeWebhookEvent).mockRejectedValue(new Error('boom'));
    try {
      const response = await POST(
        new NextRequest('https://example.test/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': serverEnv.CRON_SECRET },
        })
      );
      expect(await response.json()).toMatchObject({ replayed: 0, inboxFailures: 1 });
      expect(acknowledged).not.toHaveBeenCalled();
      expect(failed).toHaveBeenCalledWith('evt_bad', 'boom');
    } finally {
      claim.mockRestore();
      failed.mockRestore();
      recoveryClaim.mockRestore();
    }
  });

  it('acknowledges the original inbox event only after a terminal D1 receipt', async () => {
    const event = { id: 'evt_queued', type: 'checkout.session.completed', data: { object: {} } };
    const built = vi
      .spyOn(D1WebhookEvents.prototype, 'checkAndClaimEvent')
      .mockResolvedValue({ isNew: true });
    const complete = vi
      .spyOn(D1WebhookEvents.prototype, 'markEventCompleted')
      .mockResolvedValue(undefined);
    const proof = vi
      .spyOn(D1WebhookEvents.prototype, 'deliveryProof')
      .mockResolvedValue('Stripe receipt receipt-1');
    const finish = vi.fn();
    const replayOne = vi.fn(async deliver => {
      expect(await deliver(event)).toBe('Stripe receipt receipt-1');
      expect(complete.mock.invocationCallOrder[0]).toBeLessThan(proof.mock.invocationCallOrder[0]);
      return { eventId: event.id, receivedEpoch: 2 };
    });
    vi.mocked(beginWebhookRecovery).mockResolvedValue({ inbox: { replayOne }, finish } as never);
    vi.mocked(configuredApplicationDatabase).mockReturnValue({} as never);
    vi.mocked(processStripeWebhookEvent).mockResolvedValue({ handled: true });
    try {
      const response = await POST(
        new NextRequest('https://example.test/api/cron/recover-webhooks?inboxEventId=evt_queued', {
          method: 'POST',
          headers: { 'x-cron-secret': serverEnv.CRON_SECRET },
        })
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ replayed: 1, inboxFailures: 0, processed: 0 });
      expect(replayOne).toHaveBeenCalledWith(expect.any(Function), { eventId: event.id });
      expect(processStripeWebhookEvent).toHaveBeenCalledWith(event);
      expect(stripe.events.retrieve).not.toHaveBeenCalled();
      expect(finish).toHaveBeenCalledWith('sync_test_123');
    } finally {
      built.mockRestore();
      complete.mockRestore();
      proof.mockRestore();
    }
  });

  describe('Authentication', () => {
    it('should reject requests without valid CRON_SECRET', async () => {
      const response = await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'invalid_secret' },
        })
      );
      const body = await response.json();

      expect(response.status).toBe(401);
      expect(body.error).toBe('Unauthorized');
      expect(consoleSpy.error).toHaveBeenCalledWith(
        'Unauthorized cron request - invalid CRON_SECRET'
      );
    });

    it('should return 401 when x-cron-secret header is missing', async () => {
      const response = await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
        })
      );

      expect(response.status).toBe(401);
    });
  });

  describe('Recovery scenarios', () => {
    const claimFixture = {
      id: 'row_1',
      event_id: 'evt_not_found',
      event_type: 'customer.subscription.updated',
      retry_count: 0,
      last_retry_at: null,
    };

    function recoveryRequest() {
      return new NextRequest('http://localhost/api/cron/recover-webhooks', {
        method: 'POST',
        headers: { 'x-cron-secret': 'test-cron-secret' },
      });
    }

    it('marks an event unrecoverable when Stripe no longer has it', async () => {
      const claim = vi
        .spyOn(D1WebhookEvents.prototype, 'claimRecovery')
        .mockResolvedValueOnce(claimFixture as never)
        .mockResolvedValue(null as never);
      const finish = vi
        .spyOn(D1WebhookEvents.prototype, 'finishRecovery')
        .mockResolvedValue('unrecoverable' as never);
      vi.mocked(stripe.events.retrieve).mockRejectedValue({
        type: 'StripeInvalidRequestError',
        statusCode: 404,
        code: 'resource_missing',
        message: 'No such event',
      });
      vi.mocked(isStripeNotFoundError).mockReturnValue(true);
      try {
        const response = await POST(recoveryRequest());
        const body = await response.json();

        expect(response.status).toBe(200);
        expect(body.unrecoverable).toBe(1);
        expect(finish).toHaveBeenCalledWith(
          claimFixture,
          'unrecoverable',
          'Event not found in Stripe (expired or invalid)'
        );
      } finally {
        claim.mockRestore();
        finish.mockRestore();
      }
    });

    it('records a failed replay so the event is retried later', async () => {
      const claim = vi
        .spyOn(D1WebhookEvents.prototype, 'claimRecovery')
        .mockResolvedValueOnce(claimFixture as never)
        .mockResolvedValue(null as never);
      const finish = vi
        .spyOn(D1WebhookEvents.prototype, 'finishRecovery')
        .mockResolvedValue('failed' as never);
      vi.mocked(stripe.events.retrieve).mockResolvedValue({
        id: claimFixture.event_id,
        type: claimFixture.event_type,
        data: { object: {} },
      } as never);
      vi.mocked(processStripeWebhookEvent).mockRejectedValue(new Error('handler failed'));
      try {
        const body = await (await POST(recoveryRequest())).json();

        expect(body).toMatchObject({ processed: 1, recovered: 0, unrecoverable: 0 });
        expect(finish).toHaveBeenCalledWith(claimFixture, 'failed', 'handler failed');
      } finally {
        claim.mockRestore();
        finish.mockRestore();
      }
    });

    it('returns success with zeros when no events need recovery', async () => {
      const claim = vi
        .spyOn(D1WebhookEvents.prototype, 'claimRecovery')
        .mockResolvedValue(null as never);
      try {
        const response = await POST(recoveryRequest());

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          processed: 0,
          recovered: 0,
          unrecoverable: 0,
        });
        expect(createSyncRun).toHaveBeenCalledWith('webhook_recovery', expect.anything());
      } finally {
        claim.mockRestore();
      }
    });

    it('limits one run to 12 recovery claims', async () => {
      const claim = vi
        .spyOn(D1WebhookEvents.prototype, 'claimRecovery')
        .mockResolvedValue(claimFixture as never);
      const finish = vi
        .spyOn(D1WebhookEvents.prototype, 'finishRecovery')
        .mockResolvedValue('completed' as never);
      vi.mocked(processStripeWebhookEvent).mockResolvedValue({ handled: true });
      try {
        const body = await (await POST(recoveryRequest())).json();

        expect(body).toMatchObject({ processed: 12, recovered: 12 });
        expect(claim).toHaveBeenCalledTimes(12);
      } finally {
        claim.mockRestore();
        finish.mockRestore();
      }
    });

    it('reports a failure to create the sync run as a 500', async () => {
      vi.mocked(createSyncRun).mockRejectedValue(new Error('Database connection failed'));

      const response = await POST(recoveryRequest());

      expect(response.status).toBe(500);
      expect((await response.json()).error).toBe('Database connection failed');
    });
  });
});
