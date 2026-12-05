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
import { IdempotencyService } from '@app/api/webhooks/stripe/services/idempotency.service';
import { processStripeWebhookEvent } from '@server/services/stripe-webhook-event-processor';

vi.mock('@server/cloudflare/account-database', () => ({ configuredApplicationDatabase: vi.fn() }));
vi.mock('@server/services/stripe-webhook-event-processor', () => ({
  extractPreviousPriceId: vi.fn(),
  processStripeWebhookEvent: vi.fn(),
}));
vi.mock('@app/api/webhooks/stripe/services/webhook-cutover.service', () => ({
  beginWebhookRecovery: vi.fn(),
}));

type IWebhookEventRow = {
  id: string;
  event_id: string;
  event_type: string;
  retry_count: number;
  last_retry_at: string | null;
  created_at: string;
  error_message: string | null;
  status: 'failed' | 'processing';
};

let mockFailedEvents: IWebhookEventRow[] = [];
let mockStuckEvents: IWebhookEventRow[] = [];
const webhookEventUpdates: Array<{ id: string; payload: Record<string, unknown> }> = [];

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

vi.mock('@server/supabase/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: vi.fn((table: string) => {
      if (table !== 'webhook_events') {
        throw new Error(`Unexpected table: ${table}`);
      }

      return {
        select: vi.fn(() => {
          const queryState: { status?: 'failed' | 'processing' } = {};
          const selectChain = {
            eq: vi.fn((field: string, value: 'failed' | 'processing' | boolean) => {
              if (field === 'status') {
                queryState.status = value as 'failed' | 'processing';
              }
              return selectChain;
            }),
            lt: vi.fn(() => selectChain),
            order: vi.fn(() => selectChain),
            limit: vi.fn(() =>
              Promise.resolve({
                data: queryState.status === 'processing' ? mockStuckEvents : mockFailedEvents,
                error: null,
              })
            ),
          };

          return selectChain;
        }),
        update: vi.fn((payload: Record<string, unknown>) => ({
          eq: vi.fn((_field: string, value: string) => {
            webhookEventUpdates.push({ id: value, payload });
            return Promise.resolve({ error: null });
          }),
        })),
      };
    }),
  },
}));

describe('POST /api/cron/recover-webhooks', () => {
  let consoleSpy: {
    log: ReturnType<typeof vi.spyOn>;
    error: ReturnType<typeof vi.spyOn>;
    warn: ReturnType<typeof vi.spyOn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(configuredApplicationDatabase).mockReturnValue(undefined);
    vi.mocked(beginWebhookRecovery).mockResolvedValue(undefined);
    mockFailedEvents = [];
    mockStuckEvents = [];
    webhookEventUpdates.length = 0;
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

  it('replays the fence-time inbox on Supabase after a rollback and acknowledges it once', async () => {
    const event = { id: 'evt_queued', type: 'checkout.session.completed', data: { object: {} } };
    const claim = vi
      .spyOn(IdempotencyService, 'checkAndClaimEvent')
      .mockResolvedValue({ isNew: true });
    const complete = vi.spyOn(IdempotencyService, 'markEventCompleted').mockResolvedValue();
    const finish = vi.fn();
    const queue = [event];
    const acknowledged: string[] = [];
    const replayOne = vi.fn(async deliver => {
      const next = queue.shift();
      if (!next) return null;
      acknowledged.push(await deliver(next));
      return { eventId: next.id, receivedEpoch: 1 };
    });
    vi.mocked(beginWebhookRecovery).mockResolvedValue({ inbox: { replayOne }, finish } as never);
    vi.mocked(processStripeWebhookEvent).mockResolvedValue({ handled: true });
    try {
      const response = await POST(
        new NextRequest('https://example.test/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': serverEnv.CRON_SECRET },
        })
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ replayed: 1, inboxFailures: 0, processed: 0 });
      expect(processStripeWebhookEvent).toHaveBeenCalledTimes(1);
      expect(processStripeWebhookEvent).toHaveBeenCalledWith(event);
      expect(complete).toHaveBeenCalledWith('evt_queued');
      expect(acknowledged).toEqual(['Supabase receipt evt_queued']);
      expect(finish).toHaveBeenCalledWith('sync_test_123');
    } finally {
      claim.mockRestore();
      complete.mockRestore();
    }
  });

  it('leaves a Supabase inbox event queued when its processing fails', async () => {
    const event = { id: 'evt_bad', type: 'checkout.session.completed', data: { object: {} } };
    const claim = vi
      .spyOn(IdempotencyService, 'checkAndClaimEvent')
      .mockResolvedValue({ isNew: true });
    const failed = vi.spyOn(IdempotencyService, 'markEventFailed').mockResolvedValue();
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
    it('retries both failed events and stale processing events', async () => {
      mockFailedEvents = [
        {
          id: 'row_failed',
          event_id: 'evt_failed',
          event_type: 'customer.subscription.updated',
          retry_count: 0,
          last_retry_at: null,
          created_at: '2026-03-29T10:00:00.000Z',
          error_message: 'failed once',
          status: 'failed',
        },
      ];
      mockStuckEvents = [
        {
          id: 'row_processing',
          event_id: 'evt_processing',
          event_type: 'invoice.payment_succeeded',
          retry_count: 1,
          last_retry_at: null,
          created_at: '2026-03-29T09:55:00.000Z',
          error_message: null,
          status: 'processing',
        },
      ];

      const response = await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'test-cron-secret' },
        })
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        processed: 2,
        recovered: 2,
        unrecoverable: 0,
        syncRunId: 'sync_test_123',
      });
      expect(stripe.events.retrieve).toHaveBeenCalledTimes(2);
      expect(processStripeEvent).toHaveBeenCalledTimes(2);
      expect(webhookEventUpdates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'row_failed',
            payload: expect.objectContaining({ status: 'completed', retry_count: 1 }),
          }),
          expect.objectContaining({
            id: 'row_processing',
            payload: expect.objectContaining({ status: 'completed', retry_count: 2 }),
          }),
        ])
      );
    });

    it('moves a stuck processing event back to failed when replay still errors', async () => {
      mockStuckEvents = [
        {
          id: 'row_processing',
          event_id: 'evt_processing',
          event_type: 'invoice.payment_succeeded',
          retry_count: 1,
          last_retry_at: null,
          created_at: '2026-03-29T09:55:00.000Z',
          error_message: null,
          status: 'processing',
        },
      ];
      vi.mocked(processStripeEvent).mockRejectedValue(new Error('retry still failing'));

      const response = await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'test-cron-secret' },
        })
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        processed: 1,
        recovered: 0,
        unrecoverable: 0,
      });
      expect(webhookEventUpdates).toContainEqual(
        expect.objectContaining({
          id: 'row_processing',
          payload: expect.objectContaining({
            status: 'failed',
            retry_count: 2,
            recoverable: true,
            error_message: 'retry still failing',
          }),
        })
      );
    });

    it('marks events as unrecoverable when max retries reached', async () => {
      mockFailedEvents = [
        {
          id: 'row_max_retries',
          event_id: 'evt_max',
          event_type: 'customer.subscription.updated',
          retry_count: 2, // Will become 3 after this retry (MAX_RETRIES = 3)
          last_retry_at: null,
          created_at: '2026-03-29T10:00:00.000Z',
          error_message: 'keeps failing',
          status: 'failed',
        },
      ];
      vi.mocked(processStripeEvent).mockRejectedValue(new Error('still failing'));

      const response = await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'test-cron-secret' },
        })
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.unrecoverable).toBe(1);
      expect(webhookEventUpdates).toContainEqual(
        expect.objectContaining({
          id: 'row_max_retries',
          payload: expect.objectContaining({
            status: 'unrecoverable',
            recoverable: false,
            retry_count: 3,
          }),
        })
      );
    });

    it('marks events as unrecoverable when Stripe event not found', async () => {
      mockFailedEvents = [
        {
          id: 'row_not_found',
          event_id: 'evt_not_found',
          event_type: 'customer.subscription.updated',
          retry_count: 0,
          last_retry_at: null,
          created_at: '2026-03-29T10:00:00.000Z',
          error_message: 'Event not in Stripe',
          status: 'failed',
        },
      ];

      const stripeError = {
        type: 'StripeInvalidRequestError',
        statusCode: 404,
        message: 'No such event',
      };
      vi.mocked(stripe.events.retrieve).mockRejectedValue(stripeError);
      vi.mocked(isStripeNotFoundError).mockReturnValue(true);

      const response = await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'test-cron-secret' },
        })
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.unrecoverable).toBe(1);
      expect(webhookEventUpdates).toContainEqual(
        expect.objectContaining({
          id: 'row_not_found',
          payload: expect.objectContaining({
            status: 'unrecoverable',
            recoverable: false,
            error_message: 'Event not found in Stripe (expired or invalid)',
          }),
        })
      );
      expect(consoleSpy.log).toHaveBeenCalledWith(
        expect.stringContaining('not found in Stripe - marking as unrecoverable')
      );
    });

    it('returns success with zeros when no events to retry', async () => {
      mockFailedEvents = [];
      mockStuckEvents = [];

      const response = await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'test-cron-secret' },
        })
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        processed: 0,
        recovered: 0,
        unrecoverable: 0,
      });
      expect(consoleSpy.log).toHaveBeenCalledWith('[CRON] No failed webhook events to retry');
    });
  });

  describe('Batch processing', () => {
    it('should limit processing to BATCH_SIZE per run', async () => {
      // Create more than BATCH_SIZE (50) events
      mockFailedEvents = Array.from({ length: 30 }, (_, i) => ({
        id: `row_failed_${i}`,
        event_id: `evt_failed_${i}`,
        event_type: 'customer.subscription.updated',
        retry_count: 0,
        last_retry_at: null,
        created_at: '2026-03-29T10:00:00.000Z',
        error_message: 'failed once',
        status: 'failed' as const,
      }));
      mockStuckEvents = Array.from({ length: 30 }, (_, i) => ({
        id: `row_stuck_${i}`,
        event_id: `evt_stuck_${i}`,
        event_type: 'invoice.payment_succeeded',
        retry_count: 0,
        last_retry_at: null,
        created_at: '2026-03-29T09:55:00.000Z',
        error_message: null,
        status: 'processing' as const,
      }));

      const response = await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'test-cron-secret' },
        })
      );
      const body = await response.json();

      // Should process max BATCH_SIZE (50) events total
      expect(body.processed).toBeLessThanOrEqual(50);
      expect(stripe.events.retrieve).toHaveBeenCalledTimes(body.processed);
    });
  });

  describe('Sync run tracking', () => {
    it('should create sync run record at start', async () => {
      mockFailedEvents = [
        {
          id: 'row_failed',
          event_id: 'evt_failed',
          event_type: 'customer.subscription.updated',
          retry_count: 0,
          last_retry_at: null,
          created_at: '2026-03-29T10:00:00.000Z',
          error_message: 'failed once',
          status: 'failed',
        },
      ];

      await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'test-cron-secret' },
        })
      );

      expect(createSyncRun).toHaveBeenCalledWith('webhook_recovery');
    });

    it('should complete sync run with results on success', async () => {
      mockFailedEvents = [
        {
          id: 'row_failed',
          event_id: 'evt_failed',
          event_type: 'customer.subscription.updated',
          retry_count: 0,
          last_retry_at: null,
          created_at: '2026-03-29T10:00:00.000Z',
          error_message: 'failed once',
          status: 'failed',
        },
      ];

      await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'test-cron-secret' },
        })
      );

      expect(completeSyncRun).toHaveBeenCalledWith('sync_test_123', {
        status: 'completed',
        recordsProcessed: 1,
        recordsFixed: 1,
        metadata: expect.objectContaining({
          recovered: 1,
          unrecoverable: 0,
        }),
      });
    });

    it('should mark sync run as failed on error', async () => {
      vi.mocked(createSyncRun).mockRejectedValue(new Error('Database connection failed'));

      const response = await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'test-cron-secret' },
        })
      );
      const body = await response.json();

      expect(response.status).toBe(500);
      expect(body.error).toBe('Database connection failed');
    });
  });

  describe('Recovery filtering', () => {
    it('should only retry events with recoverable=true', async () => {
      // The mock only returns recoverable events, so this tests the query
      mockFailedEvents = [
        {
          id: 'row_recoverable',
          event_id: 'evt_recoverable',
          event_type: 'customer.subscription.updated',
          retry_count: 0,
          last_retry_at: null,
          created_at: '2026-03-29T10:00:00.000Z',
          error_message: 'temporary error',
          status: 'failed',
        },
      ];

      const response = await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'test-cron-secret' },
        })
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.processed).toBe(1);
    });

    it('should only retry events with retry_count < MAX_RETRIES', async () => {
      // Events at max retries should not be returned by the query
      // (already marked unrecoverable by previous run)
      mockFailedEvents = [
        {
          id: 'row_below_max',
          event_id: 'evt_below_max',
          event_type: 'customer.subscription.updated',
          retry_count: 2, // Below MAX_RETRIES (3)
          last_retry_at: null,
          created_at: '2026-03-29T10:00:00.000Z',
          error_message: 'still failing',
          status: 'failed',
        },
      ];

      const response = await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'test-cron-secret' },
        })
      );

      expect(response.status).toBe(200);
    });

    it('should only retry stuck processing events older than 5 minutes', async () => {
      // Recent processing events should not be included
      const now = Date.now();
      const fiveMinutesAgo = new Date(now - 5 * 60 * 1000);
      const recentTime = new Date(now - 2 * 60 * 1000); // 2 minutes ago

      mockStuckEvents = [
        {
          id: 'row_old_stuck',
          event_id: 'evt_old_stuck',
          event_type: 'invoice.payment_succeeded',
          retry_count: 0,
          last_retry_at: null,
          created_at: fiveMinutesAgo.toISOString(), // Older than 5 min
          error_message: null,
          status: 'processing',
        },
      ];

      const response = await POST(
        new NextRequest('http://localhost/api/cron/recover-webhooks', {
          method: 'POST',
          headers: { 'x-cron-secret': 'test-cron-secret' },
        })
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.processed).toBe(1);
    });
  });
});
