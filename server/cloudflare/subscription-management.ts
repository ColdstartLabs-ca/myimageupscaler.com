import type { IAccountDatabase } from './account-database';

interface IActiveSubscription {
  id: string;
  stripe_customer_id: string | null;
  updated_at: string;
  price_id: string;
  cancel_at_period_end: number;
  scheduled_price_id: string | null;
  scheduled_change_date: string | null;
}

export async function readD1ActiveSubscription(
  database: IAccountDatabase,
  userId: string
): Promise<IActiveSubscription | undefined> {
  const [subscriptions] = await database.batch([
    database
      .prepare(
        `SELECT s.id, s.price_id, s.scheduled_price_id, s.scheduled_change_date, s.updated_at,
         p.stripe_customer_id,s.cancel_at_period_end
       FROM subscriptions s JOIN profiles p ON p.id = s.user_id
       WHERE s.user_id = ? AND s.status IN ('active', 'trialing')
       ORDER BY s.created_at DESC, s.id DESC LIMIT 1`
      )
      .bind(userId),
  ]);
  return subscriptions.results[0] as IActiveSubscription | undefined;
}

export async function clearD1ScheduledChange(
  database: IAccountDatabase,
  userId: string,
  schedule: Pick<IActiveSubscription, 'id' | 'scheduled_price_id' | 'scheduled_change_date'>
): Promise<boolean> {
  const [updated, current] = await database.batch([
    database
      .prepare(
        `UPDATE subscriptions SET scheduled_price_id = NULL, scheduled_change_date = NULL, updated_at = ?
       WHERE id = ? AND user_id = ? AND status IN ('active', 'trialing')
         AND scheduled_price_id IS ? AND scheduled_change_date IS ? RETURNING id`
      )
      .bind(
        new Date().toISOString(),
        schedule.id,
        userId,
        schedule.scheduled_price_id,
        schedule.scheduled_change_date
      ),
    database
      .prepare('SELECT scheduled_price_id FROM subscriptions WHERE id = ? AND user_id = ?')
      .bind(schedule.id, userId),
  ]);
  return (
    Boolean(updated.results.length) ||
    (current.results[0] as { scheduled_price_id: string | null } | undefined)
      ?.scheduled_price_id === null
  );
}

export async function recordD1SubscriptionCancellation(
  database: IAccountDatabase,
  userId: string,
  observed: IActiveSubscription,
  reason: string | null
): Promise<boolean> {
  const [changed, current] = await database.batch([
    database
      .prepare(
        `UPDATE subscriptions
         SET cancel_at_period_end = 1, scheduled_price_id = NULL, scheduled_change_date = NULL,
             cancellation_reason = coalesce(?, cancellation_reason), updated_at = ?
         WHERE id = ? AND user_id = ? AND updated_at = ? AND status IN ('active', 'trialing')
           AND (cancel_at_period_end = 0 OR scheduled_price_id IS NOT NULL
             OR scheduled_change_date IS NOT NULL OR (? IS NOT NULL AND cancellation_reason IS NOT ?))
         RETURNING id`
      )
      .bind(
        reason,
        new Date().toISOString(),
        observed.id,
        userId,
        observed.updated_at,
        reason,
        reason
      ),
    database
      .prepare(
        `SELECT id FROM subscriptions
         WHERE id = ? AND user_id = ? AND status IN ('active', 'trialing')
           AND cancel_at_period_end = 1 AND scheduled_price_id IS NULL
           AND scheduled_change_date IS NULL AND (? IS NULL OR cancellation_reason = ?)`
      )
      .bind(observed.id, userId, reason, reason),
  ]);
  return Boolean(changed.results.length || current.results.length);
}
