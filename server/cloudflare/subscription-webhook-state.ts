import type Stripe from 'stripe';
import { stripe } from '@server/stripe';
import { getPlanForPriceId } from '@shared/config/stripe';
import type { IAccountDatabase } from './account-database';

export async function readD1SubscriptionDeletion(
  db: IAccountDatabase,
  customerId: string,
  subscriptionId: string
): Promise<
  | {
      userId: string;
      subscription: {
        price_id: string;
        cancellation_reason: string | null;
        current_period_end: string;
      } | null;
    }
  | undefined
> {
  const [rows] = await db.batch([
    db
      .prepare(
        `SELECT p.id, s.price_id, s.cancellation_reason, s.current_period_end
       FROM profiles p LEFT JOIN subscriptions s ON s.id = ? AND s.user_id = p.id
       WHERE p.stripe_customer_id = ?`
      )
      .bind(subscriptionId, customerId),
  ]);
  const row = rows.results[0] as
    | {
        id: string;
        price_id: string | null;
        cancellation_reason: string | null;
        current_period_end: string | null;
      }
    | undefined;
  if (!row) return;
  return {
    userId: row.id,
    subscription:
      row.price_id && row.current_period_end
        ? {
            price_id: row.price_id,
            cancellation_reason: row.cancellation_reason,
            current_period_end: row.current_period_end,
          }
        : null,
  };
}

export async function applyD1SubscriptionDeletion(
  db: IAccountDatabase,
  userId: string,
  customerId: string,
  subscriptionId: string,
  canceledAt: string
): Promise<{ changed: boolean; profileReset: boolean }> {
  const now = new Date().toISOString();
  const [changed, profile, current] = await db.batch([
    db
      .prepare(
        `UPDATE subscriptions SET status = 'canceled', canceled_at = ?,
         cancel_at_period_end = 0, scheduled_price_id = NULL, scheduled_change_date = NULL, updated_at = ?
       WHERE id = ? AND user_id = ? AND status <> 'canceled'
         AND EXISTS (SELECT 1 FROM profiles WHERE id = ? AND stripe_customer_id = ?)
       RETURNING id`
      )
      .bind(canceledAt, now, subscriptionId, userId, userId, customerId),
    db
      .prepare(
        `UPDATE profiles SET subscription_status = 'canceled', subscription_tier = NULL, updated_at = ?
       WHERE id = ? AND stripe_customer_id = ? AND changes() = 1
       AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = profiles.id
         AND s.status IN ('active', 'trialing', 'past_due', 'unpaid'))
       RETURNING id`
      )
      .bind(now, userId, customerId),
    db
      .prepare(
        `SELECT s.status FROM subscriptions s JOIN profiles p ON p.id = s.user_id
       WHERE s.id = ? AND p.id = ? AND p.stripe_customer_id = ?`
      )
      .bind(subscriptionId, userId, customerId),
  ]);
  if ((current.results[0] as { status: string } | undefined)?.status !== 'canceled') {
    throw new Error('Stripe subscription ownership or cancellation state could not be verified');
  }
  return { changed: changed.results.length === 1, profileReset: profile.results.length === 1 };
}

export async function applyD1ScheduleCompletion(
  db: IAccountDatabase,
  schedule: Stripe.SubscriptionSchedule
): Promise<void> {
  if (schedule.status !== 'completed') throw new Error('Stripe schedule has not completed');
  const subscriptionId =
    typeof schedule.subscription === 'string'
      ? schedule.subscription
      : (schedule.subscription?.id ?? schedule.released_subscription);
  if (!subscriptionId) return;
  const scheduleCustomer =
    typeof schedule.customer === 'string' ? schedule.customer : schedule.customer?.id;
  const [rows] = await db.batch([
    db
      .prepare(
        `SELECT s.user_id,s.status,s.scheduled_price_id,s.scheduled_change_date,s.updated_at,p.stripe_customer_id
       FROM subscriptions s JOIN profiles p ON p.id = s.user_id WHERE s.id = ?`
      )
      .bind(subscriptionId),
  ]);
  const state = rows.results[0] as
    | {
        user_id: string;
        status: string;
        scheduled_price_id: string | null;
        scheduled_change_date: string | null;
        updated_at: string;
        stripe_customer_id: string | null;
      }
    | undefined;
  if (!state || !scheduleCustomer || state.stripe_customer_id !== scheduleCustomer)
    throw new Error('Stripe schedule owner could not be verified');

  const price = state.scheduled_price_id;
  if (!price || !state.scheduled_change_date || !['active', 'trialing'].includes(state.status))
    return;
  const scheduledAt = Date.parse(state.scheduled_change_date) / 1000;
  const finalPhase = schedule.phases.at(-1);
  if (
    !finalPhase ||
    finalPhase.start_date !== scheduledAt ||
    !finalPhase.items.some(
      item => (typeof item.price === 'string' ? item.price : item.price.id) === price
    )
  )
    return;
  const plan = getPlanForPriceId(price);
  if (!plan) throw new Error('Stripe schedule has an unknown price');

  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const liveCustomer =
    typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
  if (subscription.id !== subscriptionId || liveCustomer !== scheduleCustomer)
    throw new Error('Stripe subscription owner could not be verified');
  if (!['active', 'trialing'].includes(subscription.status)) return;
  const attached =
    typeof subscription.schedule === 'string' ? subscription.schedule : subscription.schedule?.id;
  if (attached && attached !== schedule.id) return;
  if (!subscription.items.data.some(item => item.price.id === price))
    throw new Error('Completed schedule price has not reached Stripe subscription');

  const now = new Date().toISOString();
  const [applied, , unchangedSchedule] = await db.batch([
    db
      .prepare(
        `UPDATE subscriptions SET price_id = ?, scheduled_price_id = NULL,
         scheduled_change_date = NULL, updated_at = ?
       WHERE id = ? AND user_id = ? AND updated_at = ? AND scheduled_price_id = ?
         AND scheduled_change_date = ? AND status IN ('active','trialing') AND cancel_at_period_end = 0
         AND EXISTS (SELECT 1 FROM profiles WHERE id = ? AND stripe_customer_id = ?) RETURNING id`
      )
      .bind(
        price,
        now,
        subscriptionId,
        state.user_id,
        state.updated_at,
        price,
        state.scheduled_change_date,
        state.user_id,
        scheduleCustomer
      ),
    db
      .prepare(
        `UPDATE profiles SET subscription_tier = ?, updated_at = ?
       WHERE id = ? AND stripe_customer_id = ? AND changes() = 1 AND ? = (
         SELECT id FROM subscriptions WHERE user_id = profiles.id AND status IN ('active','trialing')
         ORDER BY created_at DESC, id DESC LIMIT 1)`
      )
      .bind(plan.key, now, state.user_id, scheduleCustomer, subscriptionId),
    db
      .prepare(
        `SELECT id FROM subscriptions WHERE id = ? AND user_id = ?
       AND scheduled_price_id = ? AND scheduled_change_date = ?
       AND status IN ('active','trialing') AND cancel_at_period_end = 0`
      )
      .bind(subscriptionId, state.user_id, price, state.scheduled_change_date),
  ]);
  if (!applied.results.length && unchangedSchedule.results.length)
    throw new Error('Subscription changed while applying schedule completion');
}
