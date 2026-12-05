import type Stripe from 'stripe';
import { getPlanForPriceId } from '@shared/config/stripe';
import { getBasePriceIdByPlanKey } from '@shared/config/pricing-regions';
import { readStripeSubscriptionPeriod } from '@server/stripe/subscription-period';
import type { IAccountDatabase } from './account-database';

export interface IObservedSubscription {
  id: string;
  user_id: string;
  stripe_customer_id: string;
  status: string | null;
  price_id: string | null;
  current_period_end: string | null;
  updated_at: string | null;
}

interface IObservedLifecycle extends IObservedSubscription {
  profile_status: string | null;
  subscription_tier: string | null;
  subscription_credits_balance: number | null;
  purchased_credits_balance: number | null;
  cancel_at_period_end: number | null;
  cancellation_reason: string | null;
}

export async function observeD1Subscription(
  db: IAccountDatabase,
  subscriptionId: string,
  customerId: string
): Promise<IObservedLifecycle> {
  const [snapshot] = await db.batch([
    db
      .prepare(
        `SELECT ? AS id,p.id AS user_id,p.stripe_customer_id,s.status,s.price_id,s.current_period_end,
          s.updated_at,s.user_id AS subscription_owner,p.subscription_status AS profile_status,
          p.subscription_tier,b.subscription AS subscription_credits_balance,
          b.purchased AS purchased_credits_balance,s.cancel_at_period_end,s.cancellation_reason
       FROM profiles p LEFT JOIN subscriptions s ON s.id = ?
       LEFT JOIN credit_balance_projection b ON b.user_id = p.id
       WHERE p.stripe_customer_id = ?`
      )
      .bind(subscriptionId, subscriptionId, customerId),
  ]);
  const row = snapshot.results[0] as
    | (IObservedLifecycle & {
        subscription_owner: string | null;
      })
    | undefined;
  if (!row || (row.subscription_owner && row.subscription_owner !== row.user_id)) {
    throw new Error('Stripe subscription ownership could not be verified');
  }
  return row;
}

export function resolveD1Subscription(subscription: Stripe.Subscription): {
  priceId: string;
  plan: NonNullable<ReturnType<typeof getPlanForPriceId>>;
  start: string;
  end: string;
} {
  const price = subscription.items.data[0]?.price.id;
  const configuredPrice =
    price && getPlanForPriceId(price)
      ? price
      : (getBasePriceIdByPlanKey(subscription.metadata?.plan_key ?? '') ?? '');
  const plan = getPlanForPriceId(configuredPrice);
  if (!plan) throw new Error('Stripe subscription has an unknown price');
  const period = readStripeSubscriptionPeriod(subscription);
  if (!period.start || !period.end || period.start >= period.end)
    throw new Error('Stripe subscription has an invalid billing period');
  return {
    priceId: configuredPrice,
    plan,
    start: new Date(period.start * 1000).toISOString(),
    end: new Date(period.end * 1000).toISOString(),
  };
}

/** True when the Stripe subscription carries `priceId`, directly or as its canonical plan price (price_data checkouts store a throwaway Stripe price). */
export function subscriptionHasD1Price(
  subscription: Stripe.Subscription,
  priceId: string
): boolean {
  if (subscription.items.data.some(item => item.price.id === priceId)) return true;
  try {
    return resolveD1Subscription(subscription).priceId === priceId;
  } catch {
    return false;
  }
}

export async function writeD1Subscription(
  db: IAccountDatabase,
  observed: IObservedSubscription,
  subscription: Stripe.Subscription,
  resolved: { priceId: string; plan: { key: string }; start: string; end: string },
  clearSchedule = false
): Promise<boolean> {
  const customerId =
    typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
  if (subscription.id !== observed.id || customerId !== observed.stripe_customer_id)
    throw new Error('Stripe returned a different subscription or customer');
  const at = new Date().toISOString();
  const isBillable = ['active', 'trialing', 'past_due', 'unpaid'].includes(subscription.status);
  const profileStatus =
    isBillable || subscription.status === 'canceled' ? subscription.status : null;
  const trialEnd = subscription.trial_end
    ? new Date(subscription.trial_end * 1000).toISOString()
    : null;
  const canceledAt = subscription.canceled_at
    ? new Date(subscription.canceled_at * 1000).toISOString()
    : null;
  const [change, , saved] = await db.batch([
    db
      .prepare(
        `INSERT INTO subscriptions (id,user_id,status,price_id,current_period_start,current_period_end,
       cancel_at_period_end,canceled_at,trial_end,created_at,updated_at)
       SELECT ?,p.id,?,?,?,?,?,?,?,?,? FROM profiles p
       WHERE p.id = ? AND p.stripe_customer_id = ?
         AND ((SELECT updated_at FROM subscriptions WHERE id = ?) IS ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status, price_id = excluded.price_id,
         current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
         trial_end = excluded.trial_end, canceled_at = excluded.canceled_at,
         cancel_at_period_end = excluded.cancel_at_period_end, updated_at = excluded.updated_at,
         scheduled_price_id = CASE WHEN ? = 1 OR excluded.cancel_at_period_end = 1 OR excluded.status = 'canceled'
           THEN NULL ELSE subscriptions.scheduled_price_id END,
         scheduled_change_date = CASE WHEN ? = 1 OR excluded.cancel_at_period_end = 1 OR excluded.status = 'canceled'
           THEN NULL ELSE subscriptions.scheduled_change_date END
       WHERE subscriptions.user_id = excluded.user_id
         AND subscriptions.status IS ? AND subscriptions.price_id IS ?
         AND subscriptions.current_period_end IS ?
       RETURNING id`
      )
      .bind(
        observed.id,
        subscription.status,
        resolved.priceId,
        resolved.start,
        resolved.end,
        Number(subscription.cancel_at_period_end),
        canceledAt,
        trialEnd,
        at,
        at,
        observed.user_id,
        customerId,
        observed.id,
        observed.updated_at,
        Number(clearSchedule),
        Number(clearSchedule),
        observed.status,
        observed.price_id,
        observed.current_period_end
      ),
    db
      .prepare(
        `UPDATE profiles SET subscription_status = ?, subscription_tier = ?, updated_at = ?
       WHERE id = ? AND stripe_customer_id = ? AND changes() = 1 AND ? = (
         SELECT id FROM subscriptions WHERE user_id = profiles.id
         ORDER BY CASE WHEN status IN ('active','trialing','past_due','unpaid') THEN 0 ELSE 1 END,
           julianday(created_at) DESC,id DESC LIMIT 1)`
      )
      .bind(
        profileStatus,
        isBillable ? resolved.plan.key : null,
        at,
        observed.user_id,
        customerId,
        observed.id
      ),
    db
      .prepare(
        `SELECT s.id FROM subscriptions s JOIN profiles p ON p.id = s.user_id
       WHERE s.id = ? AND p.id = ? AND p.stripe_customer_id = ?
         AND s.status = ? AND s.price_id = ? AND julianday(s.current_period_start) = julianday(?)
         AND julianday(s.current_period_end) = julianday(?) AND s.cancel_at_period_end = ?
         AND s.canceled_at IS ? AND s.trial_end IS ?
         AND (? = 0 OR (s.scheduled_price_id IS NULL AND s.scheduled_change_date IS NULL))`
      )
      .bind(
        observed.id,
        observed.user_id,
        customerId,
        subscription.status,
        resolved.priceId,
        resolved.start,
        resolved.end,
        Number(subscription.cancel_at_period_end),
        canceledAt,
        trialEnd,
        Number(clearSchedule)
      ),
  ]);
  if (!change.results.length && !saved.results.length)
    throw new Error('Stripe subscription changed before synchronization');
  return change.results.length === 1;
}
