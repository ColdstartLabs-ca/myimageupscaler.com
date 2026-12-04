import type { IAccountDatabase } from './account-database';
import { stripe } from '@server/stripe';

interface ISettingsRow {
  enabled: number;
  pending_enabled: number;
  threshold_credits: number;
  pack_key: string;
  last_refill_at: string | null;
  failure_reason: string | null;
}

interface IObservedCharge {
  consent_version: string;
  charge_claim_id: string | null;
  stripe_customer_id: string;
  status: string | null;
  stripe_payment_intent_id: string | null;
}

export async function readD1AutoTopUpSettings(
  db: IAccountDatabase,
  userId: string
): Promise<{
  data:
    | (Omit<ISettingsRow, 'enabled' | 'pending_enabled'> & {
        enabled: boolean;
        pending_enabled: boolean;
      })
    | null;
  repeatPackKey: string | null;
}> {
  const [settings, purchases] = await db.batch([
    db
      .prepare(
        `SELECT enabled, pending_enabled, threshold_credits, pack_key, last_refill_at, failure_reason
      FROM auto_top_up_settings WHERE user_id = ?`
      )
      .bind(userId),
    db
      .prepare(
        `SELECT description FROM credit_transactions WHERE user_id = ? AND type = 'purchase'
      AND description LIKE 'Credit pack purchase - %' ORDER BY created_at DESC, id DESC LIMIT 1`
      )
      .bind(userId),
  ]);
  const data = settings.results[0] as ISettingsRow | undefined;
  const purchase = purchases.results[0] as { description: string } | undefined;
  const pack = purchase?.description.match(/^Credit pack purchase - (small|medium|large) -/);
  return {
    data: data
      ? { ...data, enabled: data.enabled === 1, pending_enabled: data.pending_enabled === 1 }
      : null,
    repeatPackKey: pack?.[1] ?? null,
  };
}

export async function disableD1AutoTopUp(
  db: IAccountDatabase,
  userId: string
): Promise<'disabled' | 'cancelled' | 'charge_pending' | 'setting_changed'> {
  const [rows] = await db.batch([
    db
      .prepare(
        `SELECT s.consent_version, s.charge_claim_id, s.stripe_customer_id, a.status, a.stripe_payment_intent_id
       FROM auto_top_up_settings s LEFT JOIN auto_top_up_attempts a
         ON a.id = s.charge_claim_id AND a.user_id = s.user_id WHERE s.user_id = ?`
      )
      .bind(userId),
  ]);
  const observed = rows.results[0] as IObservedCharge | undefined;
  const active = observed?.status === 'claimed' || observed?.status === 'payment_pending';
  if (
    observed?.charge_claim_id &&
    (!observed.status || (active && !observed.stripe_payment_intent_id))
  ) {
    return 'charge_pending';
  }

  if (active && observed?.stripe_payment_intent_id) {
    const id = observed.stripe_payment_intent_id;
    try {
      const intent = await stripe.paymentIntents.retrieve(id);
      const owner = typeof intent.customer === 'string' ? intent.customer : intent.customer?.id;
      if (intent.id !== id || owner !== observed.stripe_customer_id) return 'charge_pending';
      const result =
        intent.status === 'canceled'
          ? intent
          : await stripe.paymentIntents.cancel(
              id,
              {},
              { idempotencyKey: `miu_disable_auto_top_up:${id}` }
            );
      if (result.id !== id || result.status !== 'canceled') return 'charge_pending';
    } catch (error) {
      console.error('[AUTO_TOP_UP_DISABLE] PaymentIntent cancellation failed', error);
      return 'charge_pending';
    }
  }

  const at = new Date().toISOString();
  const [settings, , , current] = await db.batch([
    db
      .prepare(
        `UPDATE auto_top_up_settings SET enabled = 0, pending_enabled = 0, failure_reason = 'disabled_by_user',
         charge_claim_id = NULL, charge_claimed_at = NULL, updated_at = ?
       WHERE user_id = ? AND consent_version IS ? AND charge_claim_id IS ?
       RETURNING user_id`
      )
      .bind(at, userId, observed?.consent_version ?? null, observed?.charge_claim_id ?? null),
    db
      .prepare(
        `UPDATE auto_top_up_attempts SET status = 'cancelled', error_class = 'disabled_by_user', updated_at = ?
       WHERE id = ? AND user_id = ? AND stripe_payment_intent_id = ?
         AND status IN ('claimed', 'payment_pending') AND changes() = 1`
      )
      .bind(
        at,
        active ? (observed?.charge_claim_id ?? null) : null,
        userId,
        observed?.stripe_payment_intent_id ?? null
      ),
    db
      .prepare(
        `DELETE FROM auto_top_up_checkout_consents WHERE user_id = ? AND (
       (? IS NULL AND NOT EXISTS (SELECT 1 FROM auto_top_up_settings WHERE user_id = ?)) OR
       EXISTS (SELECT 1 FROM auto_top_up_settings WHERE user_id = ? AND consent_version = ?
         AND updated_at = ? AND enabled = 0 AND pending_enabled = 0 AND charge_claim_id IS NULL))`
      )
      .bind(
        userId,
        observed?.consent_version ?? null,
        userId,
        userId,
        observed?.consent_version ?? null,
        at
      ),
    db.prepare('SELECT user_id FROM auto_top_up_settings WHERE user_id = ?').bind(userId),
  ]);
  if (!settings.results.length && (observed || current.results.length > 0))
    return 'setting_changed';
  return active ? 'cancelled' : 'disabled';
}
