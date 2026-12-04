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
