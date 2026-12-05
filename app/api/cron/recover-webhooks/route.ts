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
import { serverEnv } from '@shared/config/env';
import { stripe } from '@server/stripe/config';
import {
  createSyncRun,
  completeSyncRun,
  isStripeNotFoundError,
} from '@server/services/subscription-sync.service';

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
    database = configuredApplicationDatabase();
    const started = await beginWebhookRecovery('cloudflare');
    if (started === 'deferred') return NextResponse.json({ success: true, deferred: true });
    recovery = started;
    if (inboxEventId && !recovery)
      return NextResponse.json({ error: 'Cutover inbox replay is unavailable' }, { status: 409 });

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
          isStripeNotFoundError(error) && (error as { code?: string }).code === 'resource_missing';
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
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('[CRON] Webhook recovery failed:', errorMessage);

    // Mark sync run as failed if we created one
    if (syncRunId && database) {
      try {
        const outcome = {
          status: 'failed' as const,
          recordsProcessed: processed,
          recordsFixed: recovered,
          errorMessage,
        };
        await completeSyncRun(syncRunId, outcome, database);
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
