import type Stripe from 'stripe';
import { PaymentHandler } from '@/app/api/webhooks/stripe/handlers/payment.handler';
import { stripe } from '@server/stripe';
import { assertKnownPriceId } from '@shared/config/subscription.utils';
import {
  dailyAttemptKey,
  isAutoTopUpEligibleBalance,
  isAutoTopUpPayableStatus,
  type IAutoTopUpRunResult,
} from '@server/services/auto-top-up.service';
import { notifyAutoTopUpFailure } from '@server/services/auto-top-up-notification.service';
import { isRevenueFeatureEligible } from '@server/services/revenue-feature-rollout.service';
import type { IAccountDatabase } from './account-database';
import { configuredCreditAuthority } from './credit-authority-binding';

interface ICandidate {
  user_id: string;
  threshold_credits: number;
  pack_key: string;
  stripe_price_id: string;
  stripe_customer_id: string;
  stripe_payment_method_id: string;
  consent_version: string;
  charge_claim_id: string | null;
  stripe_payment_intent_id: string | null;
}

function verifyIntent(
  intent: Stripe.PaymentIntent,
  candidate: ICandidate,
  attemptId: string,
  expectedId?: string
): void {
  if (
    !intent.id ||
    (expectedId && intent.id !== expectedId) ||
    intent.customer !== candidate.stripe_customer_id ||
    intent.metadata?.auto_top_up !== 'true' ||
    intent.metadata.auto_top_up_attempt_id !== attemptId ||
    intent.metadata.auto_top_up_user_id !== candidate.user_id ||
    intent.metadata.auto_top_up_pack_key !== candidate.pack_key
  ) {
    throw new Error('Auto top-up PaymentIntent identity mismatch');
  }
}

async function releaseCancelled(
  db: IAccountDatabase,
  candidate: ICandidate,
  attemptId: string,
  intentId: string | null,
  at: string,
  reason: string
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `UPDATE auto_top_up_attempts SET status = 'cancelled', error_class = ?, updated_at = ?
         WHERE id = ? AND user_id = ? AND stripe_payment_intent_id IS ?
           AND status IN ('claimed', 'payment_pending')`
      )
      .bind(reason, at, attemptId, candidate.user_id, intentId),
    db
      .prepare(
        `UPDATE auto_top_up_settings SET charge_claim_id = NULL, charge_claimed_at = NULL, updated_at = ?
         WHERE user_id = ? AND charge_claim_id = ? AND changes() = 1`
      )
      .bind(at, candidate.user_id, attemptId),
  ]);
}

async function cancelUnconfirmed(
  intent: Stripe.PaymentIntent,
  candidate: ICandidate,
  attemptId: string
): Promise<void> {
  const cancelled = await stripe.paymentIntents.cancel(
    intent.id,
    {},
    { idempotencyKey: `auto-top-up-abandoned:${intent.id}` }
  );
  if (
    cancelled.id !== intent.id ||
    cancelled.customer !== candidate.stripe_customer_id ||
    cancelled.status !== 'canceled'
  ) {
    throw new Error(`Unable to cancel unconfirmed auto top-up attempt ${attemptId}`);
  }
}

async function recoverAttempt(
  db: IAccountDatabase,
  candidate: ICandidate,
  attemptId: string,
  at: string
): Promise<void> {
  const intentId = candidate.stripe_payment_intent_id;
  if (!intentId) return releaseCancelled(db, candidate, attemptId, null, at, 'stale_charge_lease');
  const intent = await stripe.paymentIntents.retrieve(intentId);
  verifyIntent(intent, candidate, attemptId, intentId);
  if (intent.status === 'succeeded') {
    await PaymentHandler.handlePaymentIntentSucceeded(intent);
  } else if (intent.status === 'canceled') {
    await releaseCancelled(db, candidate, attemptId, intent.id, at, 'stale_charge_lease');
  } else if (intent.status !== 'processing') {
    await PaymentHandler.handlePaymentIntentFailed(intent);
  }
}

async function handleCandidate(
  db: IAccountDatabase,
  candidate: ICandidate,
  authority: { readTotalBalance(id: string): Promise<number> },
  now: Date,
  result: IAutoTopUpRunResult
): Promise<void> {
  const userId = candidate.user_id;
  const at = now.toISOString();
  if (candidate.charge_claim_id) {
    await recoverAttempt(db, candidate, candidate.charge_claim_id, at);
    return;
  }
  if (!(await isRevenueFeatureEligible(userId, 'auto_top_up', db))) return;
  const balance = await authority.readTotalBalance(userId);
  if (!isAutoTopUpEligibleBalance(balance, candidate.threshold_credits)) return;
  const pack = assertKnownPriceId(candidate.stripe_price_id);
  if (
    pack.type !== 'pack' ||
    pack.key !== candidate.pack_key ||
    !['small', 'medium'].includes(pack.key)
  ) {
    throw new Error('Invalid auto top-up pack');
  }
  const price = await stripe.prices.retrieve(candidate.stripe_price_id);
  if (
    price.id !== candidate.stripe_price_id ||
    !price.active ||
    price.type !== 'one_time' ||
    !Number.isSafeInteger(price.unit_amount) ||
    !price.unit_amount ||
    price.unit_amount <= 0 ||
    !price.currency
  ) {
    throw new Error('Invalid auto top-up price');
  }

  const attemptId = crypto.randomUUID();
  const key = dailyAttemptKey(userId, candidate.consent_version, now);
  const consent = [
    userId,
    candidate.consent_version,
    candidate.stripe_price_id,
    candidate.stripe_customer_id,
    candidate.stripe_payment_method_id,
    candidate.threshold_credits,
  ];
  const [, claimed] = await db.batch([
    db
      .prepare(
        `INSERT INTO auto_top_up_attempts
         (id,user_id,idempotency_key,starting_balance,status,amount_cents,currency,pack_key,credits,stripe_customer_id)
         SELECT ?,s.user_id,?,?,'claimed',?,?,?,?,s.stripe_customer_id
         FROM auto_top_up_settings s JOIN profiles p ON p.id = s.user_id
         WHERE s.user_id = ? AND s.consent_version = ? AND s.stripe_price_id = ?
           AND s.stripe_customer_id = ? AND s.stripe_payment_method_id = ? AND s.threshold_credits = ?
           AND p.stripe_customer_id = s.stripe_customer_id AND s.enabled = 1 AND s.pending_enabled = 0
           AND s.charge_claim_id IS NULL
         ON CONFLICT(idempotency_key) DO NOTHING`
      )
      .bind(
        attemptId,
        key,
        balance,
        price.unit_amount,
        price.currency,
        pack.key,
        pack.credits,
        ...consent
      ),
    db
      .prepare(
        `UPDATE auto_top_up_settings SET charge_claim_id = ?, charge_claimed_at = ?
         WHERE user_id = ? AND changes() = 1 RETURNING user_id`
      )
      .bind(attemptId, at, userId),
  ]);
  if (!claimed.results.length) return;
  result.claimed++;

  const intent = await stripe.paymentIntents.create(
    {
      amount: price.unit_amount,
      currency: price.currency,
      customer: candidate.stripe_customer_id,
      payment_method: candidate.stripe_payment_method_id,
      confirm: false,
      metadata: {
        auto_top_up: 'true',
        auto_top_up_attempt_id: attemptId,
        auto_top_up_user_id: userId,
        auto_top_up_consent_version: candidate.consent_version,
        auto_top_up_pack_key: pack.key,
        auto_top_up_price_id: candidate.stripe_price_id,
      },
    },
    { idempotencyKey: key }
  );
  verifyIntent(intent, candidate, attemptId);
  if (
    intent.status !== 'requires_confirmation' ||
    intent.payment_method !== candidate.stripe_payment_method_id ||
    intent.amount !== price.unit_amount ||
    intent.currency !== price.currency
  ) {
    throw new Error('Unexpected newly created auto top-up PaymentIntent');
  }
  const [persisted] = await db.batch([
    db
      .prepare(
        `UPDATE auto_top_up_attempts SET status = 'payment_pending', stripe_payment_intent_id = ?, updated_at = ?
         WHERE id = ? AND user_id = ? AND status = 'claimed'
           AND EXISTS (SELECT 1 FROM auto_top_up_settings s JOIN profiles p ON p.id = s.user_id
             WHERE s.user_id = ? AND s.consent_version = ? AND s.stripe_price_id = ?
               AND s.stripe_customer_id = ? AND s.stripe_payment_method_id = ? AND s.threshold_credits = ?
               AND p.stripe_customer_id = s.stripe_customer_id AND s.charge_claim_id = ?
               AND s.enabled = 1 AND s.pending_enabled = 0)
         RETURNING id`
      )
      .bind(intent.id, at, attemptId, userId, ...consent, attemptId),
  ]);
  const eligible =
    persisted.results.length &&
    isAutoTopUpEligibleBalance(
      await authority.readTotalBalance(userId),
      candidate.threshold_credits
    ) &&
    (await isRevenueFeatureEligible(userId, 'auto_top_up', db));
  if (!eligible) {
    await cancelUnconfirmed(intent, candidate, attemptId);
    await releaseCancelled(
      db,
      candidate,
      attemptId,
      persisted.results.length ? intent.id : null,
      at,
      'eligibility_changed'
    );
    return;
  }

  const confirmed = await stripe.paymentIntents
    .confirm(intent.id, { off_session: true }, { idempotencyKey: `${key}:confirm` })
    .catch(() => stripe.paymentIntents.retrieve(intent.id));
  verifyIntent(confirmed, candidate, attemptId, intent.id);
  if (isAutoTopUpPayableStatus(confirmed.status)) {
    result.paymentPending++;
    return;
  }
  if (confirmed.status === 'canceled') {
    await releaseCancelled(
      db,
      candidate,
      attemptId,
      intent.id,
      at,
      'cancelled_before_confirmation'
    );
    return;
  }
  await PaymentHandler.handlePaymentIntentFailed(confirmed);
  result.failed++;
}

export async function runD1AutoTopUp(
  db: IAccountDatabase,
  limit: number,
  now = new Date()
): Promise<IAutoTopUpRunResult> {
  const binding = configuredCreditAuthority<{ readTotalBalance(id: string): Promise<number> }>();
  if (!binding) throw new Error('Credit authority unavailable for auto top-up');
  const at = now.toISOString();
  const cutoff = new Date(now.getTime() - 5 * 60_000).toISOString();
  const [due, pendingNotices] = await db.batch([
    db
      .prepare(
        `SELECT s.user_id,s.threshold_credits,s.pack_key,s.stripe_price_id,s.stripe_customer_id,
         s.stripe_payment_method_id,s.consent_version,s.charge_claim_id,a.stripe_payment_intent_id
       FROM auto_top_up_settings s JOIN profiles p ON p.id = s.user_id
       LEFT JOIN auto_top_up_attempts a ON a.id = s.charge_claim_id AND a.user_id = s.user_id
       LEFT JOIN credit_balance_projection b ON b.user_id = s.user_id
       WHERE s.stripe_payment_method_id IS NOT NULL AND (
         (s.charge_claim_id IS NOT NULL AND a.status IN ('claimed', 'payment_pending')
           AND coalesce(julianday(s.charge_claimed_at), 0) <= julianday(?))
         OR (s.enabled = 1 AND s.pending_enabled = 0 AND s.charge_claim_id IS NULL
           AND p.stripe_customer_id = s.stripe_customer_id
           AND b.subscription + b.purchased < s.threshold_credits AND NOT EXISTS (
             SELECT 1 FROM auto_top_up_attempts WHERE idempotency_key =
               'auto-top-up:' || s.user_id || ':' || s.consent_version || ':' || ?))
       ) ORDER BY s.last_charge_scan_at, s.user_id LIMIT ?`
      )
      .bind(cutoff, at.slice(0, 10), limit),
    db.prepare(
      `SELECT a.id, a.user_id, coalesce(s.consecutive_failures, 0) AS failures
       FROM auto_top_up_attempts a LEFT JOIN auto_top_up_settings s ON s.user_id = a.user_id
       WHERE a.failure_notification_pending = 1 ORDER BY a.updated_at LIMIT 25`
    ),
  ]);
  const candidates = due.results as ICandidate[];
  const result: IAutoTopUpRunResult = {
    scanned: candidates.length,
    claimed: 0,
    paymentPending: 0,
    failed: 0,
  };
  if (candidates.length) {
    await db.batch(
      candidates.map(candidate =>
        db
          .prepare(
            `UPDATE auto_top_up_settings SET last_charge_scan_at = ?
       WHERE user_id = ? AND (last_charge_scan_at IS NULL OR last_charge_scan_at < ?)`
          )
          .bind(at, candidate.user_id, at)
      )
    );
  }
  for (const row of pendingNotices.results as { id: string; user_id: string; failures: number }[]) {
    await notifyAutoTopUpFailure(row.user_id, row.failures, row.id, db).catch(error =>
      console.error('[AUTO_TOP_UP_PENDING_NOTICE_FAILED]', error)
    );
  }
  for (const candidate of candidates) {
    try {
      await handleCandidate(db, candidate, binding.authority, now, result);
    } catch (error) {
      result.failed++;
      console.error('[AUTO_TOP_UP_SETTING_FAILED]', { userId: candidate.user_id, error });
    }
  }
  return result;
}
