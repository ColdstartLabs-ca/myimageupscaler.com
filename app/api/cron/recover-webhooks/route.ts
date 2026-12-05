/**
 * Cron Endpoint: Recover Failed Webhooks
 *
 * Runs every 15 minutes to retry processing failed webhook events.
 * Fetches fresh event data from Stripe and re-processes using existing handlers.
 *
 * Triggered by: Cloudflare Cron Trigger (every 15 minutes)
 * Schedule: "star-slash-15 star star star star" (every 15 minutes)
 */

import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import {
  configuredApplicationDatabase,
  type IAccountDatabase,
} from '@server/cloudflare/account-database';
import type { CutoverWebhookInbox } from '@server/cloudflare/cutover-webhook-inbox.mjs';
import { D1WebhookEvents } from '@server/cloudflare/webhook-events.mjs';
import { processStripeWebhookEvent } from '@server/services/stripe-webhook-event-processor';
import { beginWebhookRecovery } from '@app/api/webhooks/stripe/services/webhook-cutover.service';
import { processStripeDelivery } from '@app/api/webhooks/stripe/services/webhook-delivery.service';
import { IdempotencyService } from '@app/api/webhooks/stripe/services/idempotency.service';
import { serverEnv } from '@shared/config/env';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import { stripe } from '@server/stripe/config';
import {
  createSyncRun,
  completeSyncRun,
  processStripeEvent,
  isStripeNotFoundError,
} from '@server/services/subscription-sync.service';

const MAX_RETRIES = 3;
const BATCH_SIZE = 50; // Process up to 50 failed events per run
const STUCK_PROCESSING_WINDOW_MS = 5 * 60 * 1000;

// Replays the Stripe events held in the cutover inbox. `deliver` returns the proof of a durable
// receipt; the inbox acknowledges an event only with that proof, so a failure leaves it queued.
async function replayInbox(
  inbox: Pick<CutoverWebhookInbox, 'replayOne'>,
  inboxEventId: string | undefined,
  deliver: (event: Stripe.Event) => Promise<string>
) {
  let replayed = 0;
  let inboxFailures = 0;
  for (let index = 0; index < (inboxEventId ? 1 : 12); index++) {
    try {
      const delivered = await inbox.replayOne(deliver, { eventId: inboxEventId });
      if (!delivered) break;
      replayed++;
    } catch (error) {
      if (inboxEventId) throw error;
      inboxFailures++;
      console.error('[CRON] Cutover inbox replay failed:', error);
    }
  }
  return { replayed, inboxFailures };
}

/**
 * POST handler for webhook recovery cron job
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  // Verify cron secret for authentication
  const cronSecret = request.headers.get('x-cron-secret');
  if (!serverEnv.CRON_SECRET || cronSecret !== serverEnv.CRON_SECRET) {
    console.error('Unauthorized cron request - invalid CRON_SECRET');
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const inboxEventId = request.nextUrl.searchParams.get('inboxEventId') ?? undefined;
  if (inboxEventId !== undefined && !/^evt_[a-zA-Z0-9_-]{1,128}$/.test(inboxEventId))
    return NextResponse.json({ error: 'Invalid Stripe event ID' }, { status: 400 });

  console.log('[CRON] Starting webhook recovery...');

  let recovery: Exclude<Awaited<ReturnType<typeof beginWebhookRecovery>>, 'deferred'>;
  let syncRunId: string | null = null;
  let database: IAccountDatabase | undefined;
  let processed = 0;
  let recovered = 0;
  let unrecoverable = 0;

  try {
    // Create sync run record
    database = configuredApplicationDatabase('WEBHOOK_RECOVERY_ON_D1');
    const started = await beginWebhookRecovery(database ? 'cloudflare' : 'supabase');
    if (started === 'deferred') return NextResponse.json({ success: true, deferred: true });
    recovery = started;
    if (inboxEventId && !recovery)
      return NextResponse.json({ error: 'Cutover inbox replay is unavailable' }, { status: 409 });

    if (database) {
      syncRunId = await createSyncRun('webhook_recovery', database);
      const receipts = new D1WebhookEvents(database);
      const { replayed, inboxFailures } = recovery
        ? await replayInbox(recovery.inbox, inboxEventId, async event => {
            await processStripeDelivery(event, true, receipts);
            const proof = await receipts.deliveryProof(event.id, event.type);
            if (!proof) throw new Error('Stripe delivery receipt is still pending');
            return proof;
          })
        : { replayed: 0, inboxFailures: 0 };
      for (let index = 0; !inboxEventId && index < 12; index++) {
        const claim = await receipts.claimRecovery();
        if (!claim) break;
        processed++;
        let status = 'completed';
        let message: string | null = null;
        try {
          const event = await stripe.events.retrieve(claim.event_id);
          if (event.id !== claim.event_id || event.type !== claim.event_type) {
            throw new Error('Stripe returned a different event identity');
          }
          if (!(await processStripeWebhookEvent(event)).handled) {
            status = 'unrecoverable';
            message = `Unhandled event type: ${event.type}`;
          }
        } catch (error) {
          const missing =
            isStripeNotFoundError(error) &&
            (error as { code?: string }).code === 'resource_missing';
          status = missing ? 'unrecoverable' : 'failed';
          message = missing
            ? 'Event not found in Stripe (expired or invalid)'
            : (error instanceof Error ? error.message : 'Webhook recovery failed').slice(0, 1000);
        }
        const committed = await receipts.finishRecovery(claim, status, message);
        if (committed === 'completed') recovered++;
        if (committed === 'unrecoverable') unrecoverable++;
      }
      await completeSyncRun(
        syncRunId,
        {
          status: 'completed',
          recordsProcessed: processed,
          recordsFixed: recovered,
          metadata: { recovered, unrecoverable, ...(recovery && { replayed, inboxFailures }) },
        },
        database
      );
      return NextResponse.json({
        success: true,
        processed,
        recovered,
        unrecoverable,
        syncRunId,
        ...(recovery && { replayed, inboxFailures }),
      });
    }
    syncRunId = await createSyncRun('webhook_recovery');

    // After a rollback to Supabase the events queued during the fence replay here. Every delivery
    // leaves a durable Supabase receipt row (a duplicate already has one), which is the proof.
    let replayed = 0;
    let inboxFailures = 0;
    if (recovery) {
      ({ replayed, inboxFailures } = await replayInbox(
        recovery.inbox,
        inboxEventId,
        async event => {
          const result = await processStripeDelivery(event, true, IdempotencyService);
          return `Supabase receipt ${event.id}${result.skipped ? ' (duplicate)' : ''}`;
        }
      ));
      if (inboxEventId) {
        await completeSyncRun(syncRunId, {
          status: 'completed',
          recordsProcessed: 0,
          recordsFixed: 0,
          metadata: { replayed, inboxFailures },
        });
        return NextResponse.json({ success: true, replayed, inboxFailures, syncRunId });
      }
    }

    const retryableSelect =
      'id, event_id, event_type, retry_count, last_retry_at, created_at, error_message, status';
    const stuckProcessingThreshold = new Date(
      Date.now() - STUCK_PROCESSING_WINDOW_MS
    ).toISOString();

    // Retry explicitly failed events first.
    const { data: failedEvents, error: failedFetchError } = await supabaseAdmin
      .from('webhook_events')
      .select(retryableSelect)
      .eq('status', 'failed')
      .eq('recoverable', true)
      .lt('retry_count', MAX_RETRIES)
      .order('created_at', { ascending: true })
      .limit(BATCH_SIZE);

    if (failedFetchError) {
      throw new Error(`Failed to fetch failed webhook events: ${failedFetchError.message}`);
    }

    // Also recover events stuck in processing after the retry window.
    const { data: stuckEvents, error: stuckFetchError } = await supabaseAdmin
      .from('webhook_events')
      .select(retryableSelect)
      .eq('status', 'processing')
      .eq('recoverable', true)
      .lt('retry_count', MAX_RETRIES)
      .lt('created_at', stuckProcessingThreshold)
      .order('created_at', { ascending: true })
      .limit(BATCH_SIZE);

    if (stuckFetchError) {
      throw new Error(`Failed to fetch stuck webhook events: ${stuckFetchError.message}`);
    }

    const failedEventList = failedEvents ?? [];
    const stuckEventList = stuckEvents ?? [];
    const retryableEvents = [...failedEventList, ...stuckEventList]
      .sort((left, right) => left.created_at.localeCompare(right.created_at))
      .slice(0, BATCH_SIZE);

    if (retryableEvents.length === 0) {
      console.log('[CRON] No failed webhook events to retry');
      await completeSyncRun(syncRunId, {
        status: 'completed',
        recordsProcessed: 0,
        recordsFixed: 0,
        ...(recovery && { metadata: { replayed, inboxFailures } }),
      });
      return NextResponse.json({
        processed: 0,
        recovered: 0,
        unrecoverable: 0,
        ...(recovery && { replayed, inboxFailures }),
      });
    }

    console.log(`[CRON] Found ${retryableEvents.length} webhook events to retry`);

    // Process each failed event
    for (const event of retryableEvents) {
      processed++;

      try {
        // Fetch fresh event data from Stripe
        console.log(
          `[CRON] Retrying webhook event ${event.event_id} (attempt ${event.retry_count + 1}/${MAX_RETRIES})`
        );

        const stripeEvent = await stripe.events.retrieve(event.event_id);

        // Re-process the event using our standard processing function
        await processStripeEvent(stripeEvent);

        // Mark event as completed
        await supabaseAdmin
          .from('webhook_events')
          .update({
            status: 'completed',
            retry_count: event.retry_count + 1,
            last_retry_at: new Date().toISOString(),
            completed_at: new Date().toISOString(),
          })
          .eq('id', event.id);

        console.log(`[CRON] Successfully recovered webhook event ${event.event_id}`);
        recovered++;
      } catch (error: unknown) {
        if (isStripeNotFoundError(error)) {
          // Event not found in Stripe (older than 30 days or deleted)
          console.log(
            `[CRON] Webhook event ${event.event_id} not found in Stripe - marking as unrecoverable`
          );

          await supabaseAdmin
            .from('webhook_events')
            .update({
              status: 'unrecoverable',
              recoverable: false,
              error_message: 'Event not found in Stripe (expired or invalid)',
              last_retry_at: new Date().toISOString(),
            })
            .eq('id', event.id);

          unrecoverable++;
        } else {
          // Other error - increment retry count
          const newRetryCount = event.retry_count + 1;
          const shouldMarkUnrecoverable = newRetryCount >= MAX_RETRIES;

          console.error(
            `[CRON] Error recovering webhook event ${event.event_id} (attempt ${newRetryCount}/${MAX_RETRIES}):`,
            error
          );

          await supabaseAdmin
            .from('webhook_events')
            .update({
              status: shouldMarkUnrecoverable ? 'unrecoverable' : 'failed',
              retry_count: newRetryCount,
              last_retry_at: new Date().toISOString(),
              error_message: error instanceof Error ? error.message : 'Unknown error',
              recoverable: !shouldMarkUnrecoverable,
            })
            .eq('id', event.id);

          if (shouldMarkUnrecoverable) {
            unrecoverable++;
          }
        }
      }
    }

    // Complete sync run with results
    await completeSyncRun(syncRunId, {
      status: 'completed',
      recordsProcessed: processed,
      recordsFixed: recovered,
      metadata: {
        recovered,
        unrecoverable,
        ...(recovery && { replayed, inboxFailures }),
      },
    });

    console.log(
      `[CRON] Webhook recovery complete: ${processed} processed, ${recovered} recovered, ${unrecoverable} unrecoverable`
    );

    return NextResponse.json({
      success: true,
      processed,
      recovered,
      unrecoverable,
      syncRunId,
      ...(recovery && { replayed, inboxFailures }),
    });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('[CRON] Webhook recovery failed:', errorMessage);

    // Mark sync run as failed if we created one
    if (syncRunId) {
      try {
        const outcome = {
          status: 'failed' as const,
          recordsProcessed: processed,
          recordsFixed: recovered,
          errorMessage,
        };
        if (database) await completeSyncRun(syncRunId, outcome, database);
        else await completeSyncRun(syncRunId, outcome);
      } catch (completeError) {
        console.error('[CRON] Failed to mark sync run as failed:', completeError);
      }
    }

    return NextResponse.json(
      {
        error: errorMessage,
        processed,
        recovered,
        unrecoverable,
      },
      { status: 500 }
    );
  } finally {
    await recovery?.finish(syncRunId);
  }
}
