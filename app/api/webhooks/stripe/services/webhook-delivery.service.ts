import type Stripe from 'stripe';
import type { D1WebhookEvents } from '@server/cloudflare/webhook-events.mjs';
import {
  extractPreviousPriceId,
  processStripeWebhookEvent,
} from '@server/services/stripe-webhook-event-processor';
import type { IdempotencyService } from './idempotency.service';

export async function processStripeDelivery(
  event: Stripe.Event,
  requireDurableReceipt: boolean,
  receipts: typeof IdempotencyService | D1WebhookEvents
) {
  // 2. Idempotency check - prevent duplicate processing
  let idempotencyResult = null;
  let idempotencyEnabled = true;

  try {
    idempotencyResult = await receipts.checkAndClaimEvent(event.id, event.type, event);
  } catch (idempotencyError) {
    if (requireDurableReceipt) throw idempotencyError;
    idempotencyEnabled = false;
    console.error(
      'Webhook idempotency table unavailable - processing without DB tracking:',
      idempotencyError
    );
  }

  if (idempotencyEnabled && idempotencyResult && !idempotencyResult.isNew) {
    console.log('[WEBHOOK_DUPLICATE_SKIPPED]', {
      eventId: event.id,
      eventType: event.type,
      existingStatus: idempotencyResult.existingStatus,
    });
    return {
      received: true,
      skipped: true,
      reason: `Event already ${idempotencyResult.existingStatus}`,
    };
  }

  // 3. Handle the event
  console.log('[WEBHOOK_EVENT_RECEIVED]', {
    eventId: event.id,
    eventType: event.type,
    timestamp: new Date().toISOString(),
    previousAttributes: event.data.previous_attributes,
    extractedPreviousPriceId: extractPreviousPriceId(event.data.previous_attributes),
  });

  try {
    const processResult = await processStripeWebhookEvent(event);

    if (!processResult.handled) {
      // MEDIUM-2 FIX: Mark unhandled events as unrecoverable instead of completed
      console.warn(`UNHANDLED WEBHOOK TYPE: ${event.type} - this may require code update`);
      if (idempotencyEnabled) {
        await receipts.markEventUnrecoverable(event.id, event.type);
      } else {
        console.warn(
          'Skipping webhook_events logging because idempotency is disabled for this event.'
        );
      }

      // Return success to prevent Stripe retries, but event is marked for investigation
      return { received: true, warning: `Unhandled event type: ${event.type}` };
    }

    // Mark event as completed after successful processing
    if (idempotencyEnabled) {
      await receipts.markEventCompleted(event.id);
    }

    return { received: true };
  } catch (processingError) {
    // Mark event as failed and re-throw
    const errorMessage =
      processingError instanceof Error ? processingError.message : 'Unknown error';
    if (idempotencyEnabled) {
      await receipts.markEventFailed(event.id, errorMessage);
    }
    throw processingError;
  }
}
