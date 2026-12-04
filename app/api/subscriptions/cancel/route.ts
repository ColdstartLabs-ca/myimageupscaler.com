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
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';

function isSchemaMissingError(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;

  return (
    error.code === 'PGRST204' ||
    (typeof error.message === 'string' &&
      (error.message.includes('schema cache') || error.message.toLowerCase().includes('column')))
  );
}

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
  let cancellationClaimed = false;
  let stripeCancellationApplied = false;
  let cancellationStartedAt: string | null = null;
  let cancellationState: {
    id: string;
    cancel_at_period_end: boolean | null;
    scheduled_price_id: string | null;
    scheduled_change_date: string | null;
  } | null = null;

  try {
    const database = configuredApplicationDatabase('SUBSCRIPTION_MANAGEMENT_ON_D1');
    if (database) return await cancelOnD1(request, database);

    // 1. Get the authenticated user from the Authorization header
    const authHeader = request.headers.get('authorization');
    if (!authHeader) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Missing authorization header',
          },
        },
        { status: 401 }
      );
    }

    // Extract the JWT token
    const token = authHeader.replace('Bearer ', '');

    // Verify the user with Supabase
    const {
      data: { user },
      error: authError,
    } = await supabaseAdmin.auth.getUser(token);

    if (authError || !user) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid authentication token',
          },
        },
        { status: 401 }
      );
    }

    // Parse request body for optional cancellation reason
    let cancellationReason: string | undefined;
    try {
      const body = await request.json();
      cancellationReason = body.reason;
    } catch {
      // No body or invalid JSON - that's okay, reason is optional
    }

    // 2. Get the user's active subscription
    const { data: subscription, error: subError } = await supabaseAdmin
      .from('subscriptions')
      .select('id, status, cancel_at_period_end, scheduled_price_id, scheduled_change_date')
      .eq('user_id', user.id)
      .in('status', ['active', 'trialing'])
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    if (subError || !subscription) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'NO_ACTIVE_SUBSCRIPTION',
            message: 'No active subscription found',
          },
        },
        { status: 400 }
      );
    }

    cancellationStartedAt = new Date().toISOString();
    cancellationState = subscription;
    const { data: claimedSubscription, error: cancellationClaimError } = await supabaseAdmin
      .from('subscriptions')
      .update({
        cancel_at_period_end: true,
        scheduled_price_id: null,
        scheduled_change_date: null,
        updated_at: cancellationStartedAt,
      })
      .eq('id', subscription.id)
      .select('updated_at')
      .maybeSingle();
    if (cancellationClaimError || !claimedSubscription) {
      throw new Error(
        `Failed to claim subscription cancellation: ${
          cancellationClaimError?.message ?? 'subscription was not updated'
        }`
      );
    }
    cancellationStartedAt = String(claimedSubscription.updated_at ?? cancellationStartedAt);
    cancellationClaimed = true;

    // Cancellation wins over any pending plan change.
    const stripeSubscription = await stripe.subscriptions.retrieve(subscription.id);
    if (stripeSubscription.schedule && typeof stripeSubscription.schedule === 'string') {
      await stripe.subscriptionSchedules.release(stripeSubscription.schedule);
    }

    // 3. Cancel the subscription in Stripe (at period end)
    const updatedSubscription = await stripe.subscriptions.update(subscription.id, {
      cancel_at_period_end: true,
    });
    stripeCancellationApplied = true;

    // 4. Update the subscription in our database
    const updateData: {
      cancel_at_period_end: boolean;
      updated_at: string;
      cancellation_reason?: string;
      scheduled_price_id: null;
      scheduled_change_date: null;
    } = {
      cancel_at_period_end: true,
      updated_at: cancellationStartedAt,
      scheduled_price_id: null,
      scheduled_change_date: null,
    };

    // Add cancellation reason if provided
    if (cancellationReason) {
      updateData.cancellation_reason = cancellationReason;
    }

    const { error: updateError } = await supabaseAdmin
      .from('subscriptions')
      .update(updateData)
      .eq('id', subscription.id);

    if (updateError) {
      console.error('Error updating subscription in database:', updateError);
      if (cancellationReason && isSchemaMissingError(updateError)) {
        const { error: fallbackError } = await supabaseAdmin
          .from('subscriptions')
          .update({
            cancel_at_period_end: true,
            updated_at: updateData.updated_at,
            scheduled_price_id: null,
            scheduled_change_date: null,
          })
          .eq('id', subscription.id);

        if (fallbackError) {
          console.error(
            'Fallback subscription update without cancellation_reason failed:',
            fallbackError
          );
        } else {
          console.log('Retried subscription update without cancellation_reason column.');
        }
      }
      // Continue anyway - Stripe is the source of truth
    }

    // Access period end timestamp - Stripe returns Unix timestamps
    const updatedSubUnknown = updatedSubscription as unknown as {
      current_period_end?: number;
    };
    const currentPeriodEnd = updatedSubUnknown.current_period_end || 0;

    return NextResponse.json({
      success: true,
      data: {
        subscription_id: subscription.id,
        cancel_at_period_end: updatedSubscription.cancel_at_period_end,
        current_period_end: currentPeriodEnd,
      },
    });
  } catch (error: unknown) {
    console.error('Cancel subscription error:', error);
    if (
      cancellationClaimed &&
      !stripeCancellationApplied &&
      cancellationState &&
      cancellationStartedAt
    ) {
      const { error: rollbackError } = await supabaseAdmin
        .from('subscriptions')
        .update({
          cancel_at_period_end: cancellationState.cancel_at_period_end,
          scheduled_price_id: cancellationState.scheduled_price_id,
          scheduled_change_date: cancellationState.scheduled_change_date,
          updated_at: new Date().toISOString(),
        })
        .eq('id', cancellationState.id)
        .eq('updated_at', cancellationStartedAt);
      if (rollbackError) {
        console.error('Failed to roll back subscription cancellation claim:', rollbackError);
      }
    }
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
