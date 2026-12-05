import type { CancellationReasonKey } from '@shared/config/cancellation-retention';
import type { IAccountDatabase } from './account-database';

export function retentionRolloutBucket(userId: string): number {
  let hash = 2166136261;
  for (let index = 0; index < userId.length; index++) {
    hash ^= userId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 100;
}

export interface IRetentionOfferMeasurement {
  subscriptionId: string;
  currentPriceId: string;
  targetPriceId: string;
  reason: CancellationReasonKey;
  currentMonthlyCents: number;
  targetMonthlyCents: number;
}

export async function readD1RetentionTreatment(
  db: IAccountDatabase,
  userId: string,
  offer: IRetentionOfferMeasurement,
  measure: boolean
): Promise<boolean> {
  const bucket = retentionRolloutBucket(userId);
  const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
  const scope = `subscription_id = ? AND user_id = ? AND event_type IN ('offer_shown', 'holdout_assigned')
    AND julianday(occurred_at) >= julianday(?)`;
  const existing = db
    .prepare(
      `SELECT variant FROM subscription_retention_events WHERE ${scope}
     ORDER BY julianday(occurred_at) DESC,id DESC LIMIT 1`
    )
    .bind(offer.subscriptionId, userId, since);
  const rollout = db.prepare(
    'SELECT enabled,treatment_percent FROM subscription_retention_rollout WHERE id = 1'
  );
  if (!measure) {
    const [cohort, config] = await db.batch([existing, rollout]);
    const settings = config.results[0] as
      | { enabled: number; treatment_percent: number }
      | undefined;
    return cohort.results.length
      ? (cohort.results[0] as { variant: string }).variant === 'treatment'
      : Boolean(settings?.enabled && bucket < settings.treatment_percent);
  }
  const [, cohort] = await db.batch([
    db
      .prepare(
        `INSERT INTO subscription_retention_events(id,event_key,subscription_id,user_id,event_type,variant,
       reason,current_price_id,target_price_id,current_monthly_cents,target_monthly_cents)
       SELECT ?, CASE WHEN treatment THEN 'shown:' ELSE 'holdout:' END || s.id || ':' ||
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),s.id,s.user_id,
         CASE WHEN treatment THEN 'offer_shown' ELSE 'holdout_assigned' END,
         CASE WHEN treatment THEN 'treatment' ELSE 'holdout' END,?,?,?,?,?
       FROM subscriptions s CROSS JOIN (
         SELECT EXISTS (SELECT 1 FROM subscription_retention_rollout
           WHERE id = 1 AND enabled = 1 AND treatment_percent > ?) AS treatment
       )
       WHERE s.id = ? AND s.user_id = ? AND s.price_id = ? AND s.status IN ('active','trialing')
         AND s.cancel_at_period_end = 0 AND s.scheduled_price_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM subscription_retention_events WHERE ${scope})
       ON CONFLICT(event_key) DO NOTHING`
      )
      .bind(
        crypto.randomUUID(),
        offer.reason,
        offer.currentPriceId,
        offer.targetPriceId,
        offer.currentMonthlyCents,
        offer.targetMonthlyCents,
        bucket,
        offer.subscriptionId,
        userId,
        offer.currentPriceId,
        offer.subscriptionId,
        userId,
        since
      ),
    existing,
  ]);
  return (cohort.results[0] as { variant: string } | undefined)?.variant === 'treatment';
}

export async function readD1AcceptedRetention(
  db: IAccountDatabase,
  userId: string,
  offer: IRetentionOfferMeasurement
): Promise<string | null> {
  const [result] = await db.batch([
    db
      .prepare(
        `SELECT s.scheduled_change_date FROM subscriptions s JOIN subscription_retention_events e
        ON e.subscription_id=s.id AND e.user_id=s.user_id
       WHERE s.id=? AND s.user_id=? AND s.price_id=? AND s.scheduled_price_id=?
         AND s.cancel_at_period_end=0 AND s.status IN ('active','trialing')
         AND e.event_key=? AND e.event_type='offer_accepted' AND e.target_price_id=?`
      )
      .bind(
        offer.subscriptionId,
        userId,
        offer.currentPriceId,
        offer.targetPriceId,
        `accepted:${offer.subscriptionId}:${offer.targetPriceId}`,
        offer.targetPriceId
      ),
  ]);
  return (
    (result.results[0] as { scheduled_change_date: string | null } | undefined)
      ?.scheduled_change_date ?? null
  );
}
