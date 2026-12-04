import type { IAccountDatabase } from './account-database';

export async function convertRecoveryIntents(
  database: IAccountDatabase,
  userId: string,
  conversion: Record<string, unknown>,
  campaignKeys: readonly string[],
  now: Date
): Promise<number> {
  const timestamp = now.toISOString();
  const [converted] = await database.batch([
    database
      .prepare(
        `UPDATE revenue_recovery_intents
         SET status = 'converted', converted_at = ?1, last_seen_at = ?1, updated_at = ?1, context = ?2
         WHERE user_id = ?3 AND status IN ('active', 'queued') RETURNING id`
      )
      .bind(timestamp, JSON.stringify({ conversion }), userId),
    database
      .prepare(
        `UPDATE email_lifecycle_queue SET status = 'cancelled',
           reason = 'purchased_after_recovery_intent', updated_at = ?,
           processing_claim_id = NULL, processing_claimed_at = NULL
         WHERE user_id = ? AND status = 'pending' AND delivery_started_at IS NULL
           AND campaign_key IN (${campaignKeys.map(() => '?').join(', ')})`
      )
      .bind(timestamp, userId, ...campaignKeys),
  ]);
  return converted.results.length;
}
