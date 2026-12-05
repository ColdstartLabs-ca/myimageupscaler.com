import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { verifyApiAuth } from '@/lib/middleware/auth';
import { subscriptionHasD1Price } from '@server/cloudflare/subscription-sync';
import {
  clearD1ScheduledChange,
  readD1ActiveSubscription,
} from '@server/cloudflare/subscription-management';
import { NextRequest, NextResponse } from 'next/server';
import { stripe } from '@server/stripe';
import { serverEnv } from '@shared/config/env';

/**
 * Cancel a scheduled subscription change (downgrade)
 * This releases the Stripe subscription schedule and clears our database fields
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Authenticate user
    const database = configuredApplicationDatabase();
    const auth = await verifyApiAuth(request);
    if ('error' in auth) return auth.error;
    const user = auth.user;

    // 2. Get user's current subscription
    const subscription = await readD1ActiveSubscription(database, user.id);

    if (!subscription) {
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

    // 3. Check if there's a scheduled change
    if (!subscription.scheduled_price_id) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'NO_SCHEDULED_CHANGE',
            message: 'No scheduled plan change to cancel',
          },
        },
        { status: 400 }
      );
    }

    console.log('[CANCEL_SCHEDULED_START]', {
      userId: user.id,
      subscriptionId: subscription.id,
      scheduledPriceId: subscription.scheduled_price_id,
      scheduledDate: subscription.scheduled_change_date,
    });

    const mock = serverEnv.STRIPE_SECRET_KEY?.includes('dummy_key') || serverEnv.ENV === 'test';
    const changed = () =>
      NextResponse.json(
        {
          success: false,
          error: {
            code: 'SCHEDULE_CHANGED',
            message: 'The scheduled plan changed. Refresh before trying again.',
          },
        },
        { status: 409 }
      );

    if (!mock) {
      const stripeSubscription = await stripe.subscriptions.retrieve(subscription.id);
      const schedule = stripeSubscription.schedule;
      const scheduleId = typeof schedule === 'string' ? schedule : schedule?.id;

      if (!scheduleId && !subscriptionHasD1Price(stripeSubscription, subscription.price_id))
        return changed();

      if (scheduleId) {
        const currentSchedule =
          typeof schedule === 'string'
            ? await stripe.subscriptionSchedules.retrieve(scheduleId)
            : schedule;
        const effective = Date.parse(subscription.scheduled_change_date ?? '') / 1000;
        const owner = currentSchedule?.subscription;
        const matches =
          (typeof owner === 'string' ? owner : owner?.id) === subscription.id &&
          effective > Date.now() / 1000 &&
          currentSchedule?.phases.some(
            phase =>
              phase.start_date === effective &&
              phase.items.some(
                item =>
                  (typeof item.price === 'string' ? item.price : item.price.id) ===
                  subscription.scheduled_price_id
              )
          );
        if (!matches) return changed();
        const released = await stripe.subscriptionSchedules.release(
          scheduleId,
          { preserve_cancel_date: true },
          { idempotencyKey: 'cancel-plan-schedule:' + scheduleId }
        );
        if (released.status !== 'released')
          throw new Error('Stripe did not confirm schedule release');
      }
    }

    if (!(await clearD1ScheduledChange(database, user.id, subscription))) return changed();

    console.log('[CANCEL_SCHEDULED_COMPLETE]', {
      userId: user.id,
      subscriptionId: subscription.id,
    });

    return NextResponse.json({
      success: true,
      data: {
        message: 'Scheduled change canceled successfully',
        ...(mock && { mock: true }),
      },
    });
  } catch (error: unknown) {
    console.error('Cancel scheduled change error:', error);
    const errorMessage = error instanceof Error ? error.message : 'An error occurred';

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
