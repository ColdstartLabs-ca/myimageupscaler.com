import { NextRequest, NextResponse } from 'next/server';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { D1WebhookEvents } from '@server/cloudflare/webhook-events.mjs';
import { WebhookVerificationService } from './services/webhook-verification.service';
import { IdempotencyService } from './services/idempotency.service';
import { beginWebhookDelivery } from './services/webhook-cutover.service';
import { processStripeDelivery } from './services/webhook-delivery.service';

export async function POST(request: NextRequest): Promise<NextResponse> {
  console.log('[WEBHOOK_POST_HANDLER_CALLED]', { timestamp: new Date().toISOString() });

  try {
    // 1. Verify webhook signature and construct event
    const { event } = await WebhookVerificationService.verifyWebhook(request);

    const delivery = await beginWebhookDelivery(event);
    if (delivery === 'queued') return NextResponse.json({ received: true, queued: true });

    let result;
    try {
      const database = configuredApplicationDatabase('STRIPE_RECEIPTS_ON_D1');
      const receipts = database ? new D1WebhookEvents(database) : IdempotencyService;
      result = await processStripeDelivery(event, Boolean(delivery || database), receipts);
      if (
        delivery &&
        receipts instanceof D1WebhookEvents &&
        !result.skipped &&
        !(await receipts.deliveryProof(event.id, event.type))
      )
        throw new Error('Stripe delivery receipt is still pending');
    } catch (error) {
      await delivery?.('uncertain');
      throw error;
    }
    await delivery?.(result.skipped ? 'aborted' : 'committed');
    return NextResponse.json(result);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Webhook handler failed';
    console.error('Webhook error:', error);

    // Client errors (signature/body issues) return 400 - don't retry
    // Server errors return 500 - Stripe will retry
    const lowerMessage = message.toLowerCase();
    const isClientError =
      lowerMessage.includes('signature') ||
      lowerMessage.includes('invalid webhook body') ||
      lowerMessage.includes('missing stripe-signature');
    const status = isClientError ? 400 : 500;

    return NextResponse.json({ error: message }, { status });
  }
}
