import type Stripe from 'stripe';

export function readStripeSubscriptionPeriod(subscription: Stripe.Subscription): {
  start: number | undefined;
  end: number | undefined;
} {
  const item = subscription.items?.data[0];
  const legacy = subscription as Stripe.Subscription & {
    current_period_start?: number;
    current_period_end?: number;
  };
  return {
    start: item?.current_period_start ?? legacy.current_period_start,
    end: item?.current_period_end ?? legacy.current_period_end,
  };
}
