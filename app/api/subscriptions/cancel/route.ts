import { verifyApiAuth } from '@/lib/middleware/auth';
import {
  configuredApplicationDatabase,
  type IAccountDatabase,
} from '@server/cloudflare/account-database';
import {
  readD1ActiveSubscription,
  recordD1SubscriptionCancellation,
} from '@server/cloudflare/subscription-management';
import { subscriptionHasD1Price } from '@server/cloudflare/subscription-sync';
import { readStripeSubscriptionPeriod } from '@server/stripe/subscription-period';
import { NextRequest, NextResponse } from 'next/server';
import { stripe } from '@server/stripe';

function cancellationError(status: number, code: string, message: string) {
  return NextResponse.json({ success: false, error: { code, message } }, { status });
}

async function cancelOnD1(request: NextRequest, database: IAccountDatabase) {
  const auth = await verifyApiAuth(request);
  if ('error' in auth) return auth.error;
  const { id: userId } = auth.user;
  const body = (await request.json().catch(() => null)) as { reason?: unknown } | null;
  if (
    body?.reason !== undefined &&
    (typeof body.reason !== 'string' || body.reason.length > 1000)
  ) {
    return cancellationError(
      400,
      'INVALID_REASON',
      'Use a cancellation reason of 1000 characters or less.'
    );
  }
  const reason = typeof body?.reason === 'string' ? body.reason.trim() || null : null;
  const observed = await readD1ActiveSubscription(database, userId);
  if (!observed) {
    return cancellationError(400, 'NO_ACTIVE_SUBSCRIPTION', 'No active subscription found');
  }
  const changed = () =>
    cancellationError(
      409,
      'SUBSCRIPTION_CHANGED',
      'The subscription changed. Refresh before trying again.'
    );
  if (!observed.stripe_customer_id) return changed();

  const subscription = await stripe.subscriptions.retrieve(observed.id);
  const customerId = (customer: typeof subscription.customer) =>
    typeof customer === 'string' ? customer : customer?.id;
  if (
    subscription.id !== observed.id ||
    customerId(subscription.customer) !== observed.stripe_customer_id ||
    !['active', 'trialing'].includes(subscription.status) ||
    !subscriptionHasD1Price(subscription, observed.price_id)
  ) {
    return changed();
  }

  const attached = subscription.schedule;
  if (attached) {
    const schedule =
      typeof attached === 'string'
        ? await stripe.subscriptionSchedules.retrieve(attached)
        : attached;
    const owner = schedule.subscription;
    const releasedOwner = schedule.released_subscription;
    const active = (typeof owner === 'string' ? owner : owner?.id) === subscription.id;
    if (active) {
      const released = await stripe.subscriptionSchedules.release(
        schedule.id,
        { preserve_cancel_date: true },
        { idempotencyKey: 'cancel-plan-schedule:' + schedule.id }
      );
      if (released.status !== 'released' || released.released_subscription !== subscription.id) {
        throw new Error('Stripe did not confirm schedule release');
      }
    } else if (schedule.status !== 'released' || releasedOwner !== subscription.id) {
      return changed();
    }
  }

  const cancelled = subscription.cancel_at_period_end
    ? subscription
    : await stripe.subscriptions.update(
        subscription.id,
        { cancel_at_period_end: true },
        { idempotencyKey: `cancel-subscription:${subscription.id}:${observed.updated_at}` }
      );
  const { end } = readStripeSubscriptionPeriod(cancelled);
  if (
    cancelled.id !== observed.id ||
    customerId(cancelled.customer) !== observed.stripe_customer_id ||
    !cancelled.cancel_at_period_end ||
    !end
  ) {
    throw new Error('Stripe did not confirm end-of-period cancellation');
  }

  if (!(await recordD1SubscriptionCancellation(database, userId, observed, reason)))
    return changed();
  return NextResponse.json({
    success: true,
    data: { subscription_id: cancelled.id, cancel_at_period_end: true, current_period_end: end },
  });
}

export async function POST(request: NextRequest) {
  try {
    return await cancelOnD1(request, configuredApplicationDatabase());
  } catch (error: unknown) {
    console.error('Cancel subscription error:', error);
    const errorMessage =
      error instanceof Error ? error.message : 'An error occurred canceling subscription';
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: errorMessage,
        },
      },
      { status: 500 }
    );
  }
}
