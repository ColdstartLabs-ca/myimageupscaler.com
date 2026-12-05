import type { IAccountDatabase } from '@server/cloudflare/account-database';
import { readD1BillingEmail } from '@server/cloudflare/auto-top-up-settlement';
import { getEmailService } from '@server/services/email.service';

export async function notifyAutoTopUpFailure(
  userId: string,
  failures: number,
  attemptId: string,
  database: IAccountDatabase
): Promise<void> {
  const claimId = crypto.randomUUID();
  const now = new Date();
  const at = now.toISOString();
  const cutoff = new Date(now.getTime() - 5 * 60_000).toISOString();
  const [claim] = await database.batch([
    database
      .prepare(
        `UPDATE auto_top_up_attempts SET failure_notification_claim_id = ?, failure_notification_claimed_at = ?
       WHERE id = ? AND user_id = ? AND status = 'failed' AND failure_notification_pending = 1
         AND (failure_notification_claim_id IS NULL OR julianday(failure_notification_claimed_at) < julianday(?))
       RETURNING id`
      )
      .bind(claimId, at, attemptId, userId, cutoff),
  ]);
  if (!claim.results.length) return;
  try {
    const email = await readD1BillingEmail(database, userId);
    if (email) {
      const sent = await getEmailService().send({
        to: email,
        userId,
        type: 'transactional',
        template: 'auto-top-up-failure',
        data: { paused: failures >= 3 },
      });
      if (!sent.success) throw new Error('Unable to send auto top-up failure notice');
    }
    await database.batch([
      database
        .prepare(
          `UPDATE auto_top_up_attempts SET failure_notification_pending = 0,
         failure_notification_claim_id = NULL, failure_notification_claimed_at = NULL,
         failure_notified_at = ? WHERE id = ? AND user_id = ? AND failure_notification_claim_id = ?`
        )
        .bind(at, attemptId, userId, claimId),
    ]);
  } catch (error) {
    await database.batch([
      database
        .prepare(
          `UPDATE auto_top_up_attempts SET failure_notification_claim_id = NULL, failure_notification_claimed_at = NULL
         WHERE id = ? AND user_id = ? AND failure_notification_claim_id = ?`
        )
        .bind(attemptId, userId, claimId),
    ]);
    throw error;
  }
}
