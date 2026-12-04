import type { IAccountDatabase } from './account-database';

interface IActiveSubscription {
  id: string;
  price_id: string;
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
        `SELECT id, price_id, scheduled_price_id, scheduled_change_date FROM subscriptions
       WHERE user_id = ? AND status IN ('active', 'trialing')
       ORDER BY created_at DESC, id DESC LIMIT 1`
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
