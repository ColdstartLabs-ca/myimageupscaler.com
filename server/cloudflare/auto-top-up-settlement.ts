import type Stripe from 'stripe';
import { stripe } from '@server/stripe';
import type { IAccountDatabase } from './account-database';
import { configuredCreditAuthority } from './credit-authority-binding';

interface IAutoTopUpAttempt {
  id: string;
  user_id: string;
  status: 'claimed' | 'payment_pending' | 'succeeded' | 'failed' | 'cancelled';
  amount_cents: number;
  currency: string;
  pack_key: string;
  credits: number;
  stripe_customer_id: string | null;
}

async function readBoundAttempt(
  db: IAccountDatabase,
  intent: Stripe.PaymentIntent,
  userId: string,
  attemptId: string
) {
  const [result] = await db.batch([
    db
      .prepare(
        `SELECT a.id, a.user_id, a.status, a.amount_cents, a.currency, a.pack_key, a.credits,
         coalesce(a.stripe_customer_id, s.stripe_customer_id) AS stripe_customer_id
       FROM auto_top_up_attempts a LEFT JOIN auto_top_up_settings s
         ON s.charge_claim_id = a.id AND s.user_id = a.user_id
       WHERE a.id = ? AND a.user_id = ? AND a.stripe_payment_intent_id = ?`
      )
      .bind(attemptId, userId, intent.id),
  ]);
  const attempt = result.results[0] as IAutoTopUpAttempt | undefined;
  if (!attempt) throw new Error('Unknown auto top-up attempt');
  const customer = typeof intent.customer === 'string' ? intent.customer : intent.customer?.id;
  if (
    (attempt.status === 'payment_pending' || attempt.stripe_customer_id) &&
    (!customer || customer !== attempt.stripe_customer_id)
  ) {
    throw new Error('Auto top-up customer mismatch');
  }
  if (
    attempt.amount_cents !== intent.amount ||
    attempt.currency !== intent.currency ||
    !attempt.pack_key ||
    !Number.isSafeInteger(attempt.credits) ||
    attempt.credits <= 0 ||
    attempt.pack_key !== intent.metadata.auto_top_up_pack_key
  ) {
    throw new Error('Invalid auto top-up amount or pack');
  }
  return attempt;
}

export async function settleD1AutoTopUpSuccess(
  db: IAccountDatabase,
  intent: Stripe.PaymentIntent,
  userId: string,
  attemptId: string
): Promise<{ attempt: IAutoTopUpAttempt; fresh: boolean }> {
  const attempt = await readBoundAttempt(db, intent, userId, attemptId);
  if (intent.status !== 'succeeded' || intent.amount_received !== attempt.amount_cents)
    throw new Error('Auto top-up amount mismatch');
  if (attempt.status === 'succeeded') return { attempt, fresh: false };
  if (attempt.status !== 'payment_pending') throw new Error('Auto top-up attempt cannot settle');

  const binding = configuredCreditAuthority<{
    addPurchasedCredits(
      userId: string,
      amount: number,
      reference: string,
      description: string
    ): Promise<number>;
    flush(): Promise<void>;
  }>();
  if (!binding) throw new Error('Credit authority unavailable for auto top-up');

  const reference = `auto_top_up:${intent.id}`;
  await binding.authority.addPurchasedCredits(
    userId,
    attempt.credits,
    reference,
    'Automatic credit top-up'
  );
  await binding.authority.flush();
  const now = new Date().toISOString();
  const [updated, , durable] = await db.batch([
    db
      .prepare(
        `UPDATE auto_top_up_attempts
       SET status = 'succeeded', credited_transaction_id = (
         SELECT id FROM credit_transactions WHERE user_id = ?1 AND reference_id = ?2
           AND type = 'purchase' AND amount = ?3
       ), error_class = NULL, updated_at = ?4
       WHERE id = ?5 AND user_id = ?1 AND stripe_payment_intent_id = ?6 AND status = 'payment_pending'
         AND (SELECT count(*) FROM credit_transactions WHERE user_id = ?1 AND reference_id = ?2
           AND type = 'purchase' AND amount = ?3) = 1 RETURNING id`
      )
      .bind(userId, reference, attempt.credits, now, attemptId, intent.id),
    db
      .prepare(
        `UPDATE auto_top_up_settings SET charge_claim_id = NULL, charge_claimed_at = NULL,
         consecutive_failures = 0, failure_reason = NULL, last_refill_at = ?, updated_at = ?
       WHERE user_id = ? AND charge_claim_id = ? AND changes() = 1`
      )
      .bind(now, now, userId, attemptId),
    db
      .prepare(
        `SELECT id FROM auto_top_up_attempts WHERE id = ? AND user_id = ?
       AND stripe_payment_intent_id = ? AND status = 'succeeded' AND credited_transaction_id IS NOT NULL`
      )
      .bind(attemptId, userId, intent.id),
  ]);
  if (!durable.results.length) throw new Error('Auto top-up credit projection is pending');
  return { attempt, fresh: Boolean(updated.results.length) };
}

export async function settleD1AutoTopUpFailure(
  db: IAccountDatabase,
  intent: Stripe.PaymentIntent,
  userId: string,
  attemptId: string,
  reason: string
): Promise<number | null> {
  const attempt = await readBoundAttempt(db, intent, userId, attemptId);
  if (attempt.status !== 'payment_pending') return null;
  const cancelled = await stripe.paymentIntents
    .cancel(intent.id, {}, { idempotencyKey: `auto-top-up-failed:${intent.id}` })
    .catch(async error => {
      const current = await stripe.paymentIntents.retrieve(intent.id);
      if (current.status === 'canceled' || current.status === 'succeeded') return current;
      throw error;
    });
  const customer =
    typeof cancelled.customer === 'string' ? cancelled.customer : cancelled.customer?.id;
  if (cancelled.id !== intent.id || customer !== attempt.stripe_customer_id)
    throw new Error('Auto top-up customer mismatch');
  if (cancelled.status === 'succeeded') return null;
  if (cancelled.status !== 'canceled')
    throw new Error('Unable to confirm auto top-up cancellation');

  const now = new Date().toISOString();
  const [, setting] = await db.batch([
    db
      .prepare(
        `UPDATE auto_top_up_attempts SET status = 'failed', error_class = ?, updated_at = ?,
         failure_notification_pending = 1
       WHERE id = ? AND user_id = ? AND stripe_payment_intent_id = ? AND status = 'payment_pending'
         AND EXISTS (SELECT 1 FROM auto_top_up_settings WHERE user_id = ? AND charge_claim_id = ?)`
      )
      .bind(reason, now, attemptId, userId, intent.id, userId, attemptId),
    db
      .prepare(
        `UPDATE auto_top_up_settings SET consecutive_failures = consecutive_failures + 1,
         enabled = CASE WHEN consecutive_failures >= 2 THEN 0 ELSE enabled END, failure_reason = ?,
         charge_claim_id = NULL, charge_claimed_at = NULL, updated_at = ?
       WHERE user_id = ? AND charge_claim_id = ? AND changes() = 1 RETURNING consecutive_failures`
      )
      .bind(reason, now, userId, attemptId),
  ]);
  return (
    (setting.results[0] as { consecutive_failures: number } | undefined)?.consecutive_failures ??
    null
  );
}

export async function readD1BillingEmail(
  db: IAccountDatabase,
  userId: string
): Promise<string | undefined> {
  const [row] = await db.batch([
    db.prepare('SELECT email FROM "user" WHERE id = ? AND emailVerified = 1').bind(userId),
  ]);
  return (row.results[0] as { email: string } | undefined)?.email;
}
