import type { IAccountDatabase } from './account-database';
import { stripe } from '@server/stripe';

interface ICheckoutAccount {
  stripe_customer_id: string | null;
  signup_country: string | null;
  has_active_subscription: number;
}

export async function readD1CheckoutAccount(
  db: IAccountDatabase,
  userId: string
): Promise<ICheckoutAccount | undefined> {
  const [profiles] = await db.batch([
    db
      .prepare(
        `SELECT p.stripe_customer_id, p.signup_country, EXISTS (
        SELECT 1 FROM subscriptions s WHERE s.user_id = p.id AND s.status IN ('active', 'trialing')
      ) AS has_active_subscription FROM profiles p WHERE p.id = ?`
      )
      .bind(userId),
  ]);
  return profiles.results[0] as ICheckoutAccount | undefined;
}

export async function replaceD1CheckoutCustomer(
  db: IAccountDatabase,
  user: { id: string; email?: string },
  observedId: string | null
): Promise<string> {
  const customer = await stripe.customers.create(
    { email: user.email, metadata: { supabase_user_id: user.id } },
    { idempotencyKey: `miu_customer:${user.id}:${observedId ?? 'new'}` }
  );
  return associateD1StripeCustomer(db, user.id, customer.id, observedId);
}

export async function associateD1StripeCustomer(
  db: IAccountDatabase,
  userId: string,
  customerId: string,
  observedId: string | null
): Promise<string> {
  const [, profiles] = await db.batch([
    db
      .prepare(
        'UPDATE profiles SET stripe_customer_id = ?, updated_at = ? WHERE id = ? AND stripe_customer_id IS ?'
      )
      .bind(customerId, new Date().toISOString(), userId, observedId),
    db.prepare('SELECT stripe_customer_id FROM profiles WHERE id = ?').bind(userId),
  ]);
  const saved = profiles.results[0] as { stripe_customer_id: string | null } | undefined;
  if (!saved?.stripe_customer_id) throw new Error('Stripe customer could not be associated');
  return saved.stripe_customer_id;
}

export async function saveD1CheckoutConsent(
  db: IAccountDatabase,
  consent: {
    id: string;
    userId: string;
    threshold: number;
    pack: string;
    priceId: string;
    customerId: string;
  }
): Promise<boolean> {
  const [saved] = await db.batch([
    db
      .prepare(
        `INSERT INTO auto_top_up_checkout_consents
        (consent_version, user_id, threshold_credits, pack_key, stripe_price_id, stripe_customer_id, consented_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(consent_version) DO UPDATE SET consent_version = excluded.consent_version
       WHERE user_id = excluded.user_id AND threshold_credits = excluded.threshold_credits
         AND pack_key = excluded.pack_key AND stripe_price_id = excluded.stripe_price_id
         AND stripe_customer_id = excluded.stripe_customer_id
       RETURNING consent_version`
      )
      .bind(
        consent.id,
        consent.userId,
        consent.threshold,
        consent.pack,
        consent.priceId,
        consent.customerId,
        new Date().toISOString()
      ),
  ]);
  return saved.results.length === 1;
}

export async function attachD1CheckoutConsent(
  db: IAccountDatabase,
  userId: string,
  consentId: string,
  sessionId: string,
  customerId: string
): Promise<boolean> {
  const [attached] = await db.batch([
    db
      .prepare(
        `UPDATE auto_top_up_checkout_consents SET checkout_session_id = ?, stripe_customer_id = ?
       WHERE consent_version = ? AND user_id = ?
         AND (checkout_session_id IS NULL OR checkout_session_id = ?)
         AND EXISTS(SELECT 1 FROM profiles WHERE id = ? AND stripe_customer_id = ?)
       RETURNING consent_version`
      )
      .bind(sessionId, customerId, consentId, userId, sessionId, userId, customerId),
  ]);
  return attached.results.length === 1;
}

export async function clearD1CheckoutConsent(
  db: IAccountDatabase,
  userId: string,
  consentId: string,
  reason: string,
  sessionId?: string
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `DELETE FROM auto_top_up_checkout_consents
       WHERE user_id = ? AND consent_version = ? AND checkout_session_id IS NULL`
      )
      .bind(userId, consentId),
    db
      .prepare(
        `UPDATE auto_top_up_settings SET pending_enabled = 0, failure_reason = ?,
        checkout_session_id = COALESCE(?, checkout_session_id), updated_at = ?
       WHERE user_id = ? AND consent_version = ? AND pending_enabled = 1`
      )
      .bind(reason, sessionId ?? null, new Date().toISOString(), userId, consentId),
  ]);
}
