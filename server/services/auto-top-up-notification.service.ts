import type { IAccountDatabase } from '@server/cloudflare/account-database';
import { readD1BillingEmail } from '@server/cloudflare/auto-top-up-settlement';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';
import { getEmailService } from '@server/services/email.service';

export async function notifyAutoTopUpFailure(
  userId: string,
  failures: number,
  attemptId: string,
  database?: IAccountDatabase
): Promise<void> {
  const claimId = crypto.randomUUID();
  if (database) {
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
    return;
  }

  const { data: claimed, error: claimError } = await supabaseAdmin.rpc(
    'claim_auto_top_up_failure_notification',
    { p_attempt_id: attemptId, p_claim_id: claimId }
  );
  if (claimError) {
    throw new Error(`Unable to claim auto-top-up notice: ${claimError.message}`);
  }
  if (claimed !== true) return;

  try {
    const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
    if (error) throw new Error(`Unable to load auto top-up email recipient: ${error.message}`);
    if (data.user?.email) {
      await getEmailService().send({
        to: data.user.email,
        userId,
        type: 'transactional',
        template: 'auto-top-up-failure',
        data: { paused: failures >= 3 },
      });
    }
    const { error: updateError } = await supabaseAdmin
      .from('auto_top_up_attempts')
      .update({
        failure_notification_pending: false,
        failure_notification_claim_id: null,
        failure_notification_claimed_at: null,
        failure_notified_at: new Date().toISOString(),
      })
      .eq('id', attemptId)
      .eq('failure_notification_claim_id', claimId);
    if (updateError) {
      throw new Error(`Unable to mark auto-top-up notice sent: ${updateError.message}`);
    }
  } catch (error) {
    await supabaseAdmin
      .from('auto_top_up_attempts')
      .update({
        failure_notification_claim_id: null,
        failure_notification_claimed_at: null,
      })
      .eq('id', attemptId)
      .eq('failure_notification_claim_id', claimId);
    throw error;
  }
}
