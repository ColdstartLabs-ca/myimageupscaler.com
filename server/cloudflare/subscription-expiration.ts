import type { IAccountDatabase } from './account-database';
import { stripe } from '@server/stripe/config';
import { readStripeSubscriptionPeriod } from '@server/stripe/subscription-period';
import { getPlanForPriceId } from '@shared/config/stripe';
import { getBasePriceIdByPlanKey } from '@shared/config/pricing-regions';
import { isStripeNotFoundError } from '@server/services/subscription-sync.service';

const pageSize = 12;

interface IExpiredSubscription {
  id: string;
  user_id: string;
  current_period_end: string;
  updated_at: string;
  stripe_customer_id: string | null;
}

export async function findD1ExpiredSubscriptions(database: IAccountDatabase): Promise<{
  subscriptions: IExpiredSubscription[];
  nextId: string | null;
}> {
  const [page] = await database.batch([
    database
      .prepare(
        `SELECT s.id, s.user_id, s.current_period_end, s.updated_at, p.stripe_customer_id
       FROM subscriptions s JOIN profiles p ON p.id = s.user_id
       WHERE s.status = 'active' AND s.id GLOB 'sub_*'
         AND julianday(s.current_period_end) < julianday(?)
         AND s.id > COALESCE((
           SELECT json_extract(metadata, '$.nextId') FROM sync_runs
           WHERE job_type = 'expiration_check' AND status = 'completed'
           ORDER BY started_at DESC, id DESC LIMIT 1
         ), '')
       ORDER BY s.id LIMIT ?`
      )
      .bind(new Date().toISOString(), pageSize + 1),
  ]);
  const subscriptions = (page.results as IExpiredSubscription[]).slice(0, pageSize);
  return {
    subscriptions,
    nextId: page.results.length > pageSize ? subscriptions[pageSize - 1].id : null,
  };
}

export async function refreshD1ExpiredSubscription(
  database: IAccountDatabase,
  observed: IExpiredSubscription
): Promise<boolean> {
  const subscription = await stripe.subscriptions.retrieve(observed.id).catch((error: unknown) => {
    if (isStripeNotFoundError(error) && (error as { code?: string }).code === 'resource_missing')
      return null;
    throw error;
  });
  const customer = subscription?.customer;
  if (
    subscription &&
    (subscription.id !== observed.id ||
      !observed.stripe_customer_id ||
      (typeof customer === 'string' ? customer : customer?.id) !== observed.stripe_customer_id)
  ) {
    throw new Error('Subscription customer does not match the observed account');
  }

  const status = subscription?.status ?? 'canceled';
  const now = new Date().toISOString();
  let start: string | null = null;
  let end: string | null = null;
  let priceId: string | null = null;
  let tier: string | null = null;
  if (subscription) {
    const period = readStripeSubscriptionPeriod(subscription);
    if (!period.start || !period.end || period.start >= period.end) {
      throw new Error('Invalid subscription period');
    }
    start = new Date(period.start * 1000).toISOString();
    end = new Date(period.end * 1000).toISOString();
    if (status === 'active' && Date.parse(end) <= Date.parse(observed.current_period_end))
      return false;
    if (status !== 'active' && status !== 'canceled') {
      const rawPriceId = subscription.items.data[0]?.price.id;
      priceId =
        rawPriceId && getPlanForPriceId(rawPriceId)
          ? rawPriceId
          : (getBasePriceIdByPlanKey(subscription.metadata?.plan_key ?? '') ?? null);
      tier = priceId ? (getPlanForPriceId(priceId)?.key ?? null) : null;
      if (!tier || !['trialing', 'past_due', 'unpaid'].includes(status)) {
        throw new Error('Unsupported subscription status or price');
      }
    }
  }

  const [updated] = await database.batch([
    database
      .prepare(
        `UPDATE subscriptions SET status = ?, price_id = COALESCE(?, price_id),
         current_period_start = COALESCE(?, current_period_start),
         current_period_end = COALESCE(?, current_period_end),
         cancel_at_period_end = COALESCE(?, cancel_at_period_end),
         canceled_at = CASE WHEN ? = 'canceled' THEN ? ELSE canceled_at END, updated_at = ?
       WHERE id = ? AND user_id = ? AND status = 'active'
         AND updated_at = ? AND current_period_end = ?
         AND EXISTS (SELECT 1 FROM profiles WHERE id = ? AND stripe_customer_id IS ?)
       RETURNING id`
      )
      .bind(
        status,
        priceId,
        start,
        end,
        subscription ? Number(subscription.cancel_at_period_end) : null,
        status,
        subscription?.canceled_at ? new Date(subscription.canceled_at * 1000).toISOString() : now,
        now,
        observed.id,
        observed.user_id,
        observed.updated_at,
        observed.current_period_end,
        observed.user_id,
        observed.stripe_customer_id
      ),
    database
      .prepare(
        `UPDATE profiles SET subscription_status = ?, subscription_tier = ?, updated_at = ?
       WHERE id = ? AND ? <> 'active' AND changes() = 1
         AND NOT EXISTS (
           SELECT 1 FROM subscriptions AS other WHERE other.user_id = profiles.id
             AND other.id <> ? AND other.status IN ('active', 'trialing', 'past_due')
         )`
      )
      .bind(status, tier, now, observed.user_id, status, observed.id),
  ]);
  return updated.results.length === 1;
}
