import { stripe } from '@server/stripe';
import type { IAccountDatabase } from './account-database';
import { configuredCreditAuthority } from './credit-authority-binding';
import {
  observeD1Subscription,
  resolveD1Subscription,
  writeD1Subscription,
} from './subscription-sync';

interface IInvoiceAccount {
  id: string;
  subscription_tier: string | null;
  subscription_user_id: string | null;
  subscription_credits_balance: number | null;
  purchased_credits_balance: number | null;
  existing_grant: number;
}

export async function readD1InvoiceAccount(
  db: IAccountDatabase,
  customerId: string,
  subscriptionId: string,
  invoiceId: string
): Promise<IInvoiceAccount> {
  const [account] = await db.batch([
    db
      .prepare(
        `SELECT p.id,p.subscription_tier,s.user_id AS subscription_user_id,
         b.subscription AS subscription_credits_balance, b.purchased AS purchased_credits_balance, EXISTS(
         SELECT 1 FROM credit_transactions c
         WHERE c.reference_id = ? AND c.user_id = p.id AND c.type = 'subscription' AND c.amount > 0
       ) AS existing_grant
       FROM profiles p LEFT JOIN subscriptions s ON s.id = ?
       LEFT JOIN credit_balance_projection b ON b.user_id = p.id
       WHERE p.stripe_customer_id = ?`
      )
      .bind('invoice_' + invoiceId, subscriptionId, customerId),
  ]);
  const profile = account.results[0] as IInvoiceAccount | undefined;
  if (!profile) throw new Error('No account for Stripe invoice customer');
  if (profile.subscription_user_id && profile.subscription_user_id !== profile.id)
    throw new Error('Invoice subscription belongs to a different account');
  if (!profile.subscription_user_id) {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId);
    const customer =
      typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
    if (subscription.id !== subscriptionId || customer !== customerId)
      throw new Error('Stripe invoice subscription ownership could not be verified');
  }
  return profile;
}

export async function applyD1SubscriptionInvoice(
  userId: string,
  invoiceId: string,
  credits: number,
  maxRollover: number,
  expirationMode: 'never' | 'end_of_cycle' | 'rolling_window',
  planName: string
): Promise<number> {
  const binding = configuredCreditAuthority<{
    applySubscriptionInvoice(
      id: string,
      reference: string,
      credits: number,
      maxRollover: number,
      expirationMode: string,
      planName: string
    ): Promise<{ creditsAdded: number }>;
    flush(): Promise<void>;
  }>();
  if (!binding) throw new Error('Credit authority unavailable for subscription invoice');
  const result = await binding.authority.applySubscriptionInvoice(
    userId,
    'invoice_' + invoiceId,
    credits,
    maxRollover,
    expirationMode,
    planName
  );
  await binding.authority.flush();
  return result.creditsAdded;
}

export async function recordD1RetentionBillingEvent(
  db: IAccountDatabase,
  params: {
    subscriptionId: string;
    sourceId: string;
    eventType: 'invoice_paid' | 'billing_error';
    amountCents?: number;
  }
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO subscription_retention_events
       (id,event_key,subscription_id,user_id,event_type,variant,amount_cents)
       SELECT ?,?,cohort.subscription_id,cohort.user_id,?,cohort.variant,?
       FROM subscription_retention_events cohort
       WHERE cohort.subscription_id = ? AND cohort.event_type IN ('offer_shown', 'holdout_assigned')
       ORDER BY cohort.occurred_at,cohort.id LIMIT 1
       ON CONFLICT(event_key) DO NOTHING`
      )
      .bind(
        crypto.randomUUID(),
        params.eventType + ':' + params.sourceId,
        params.eventType,
        params.amountCents ?? 0,
        params.subscriptionId
      ),
  ]);
}

export async function recordD1RetentionRefund(
  db: IAccountDatabase,
  userId: string,
  sourceId: string,
  amountCents: number,
  invoiceId: string
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO subscription_retention_events
       (id,event_key,subscription_id,user_id,event_type,variant,amount_cents)
       SELECT ?,?,payment.subscription_id,payment.user_id,'refund',payment.variant,?
       FROM subscription_retention_events payment WHERE payment.user_id = ? AND payment.event_key = ?
       ON CONFLICT(event_key) DO UPDATE SET
         amount_cents = max(coalesce(subscription_retention_events.amount_cents, 0), excluded.amount_cents),
         occurred_at = CASE WHEN julianday(excluded.occurred_at) > julianday(subscription_retention_events.occurred_at)
           THEN excluded.occurred_at ELSE subscription_retention_events.occurred_at END`
      )
      .bind(
        crypto.randomUUID(),
        'refund:' + sourceId,
        amountCents,
        userId,
        'invoice_paid:' + invoiceId
      ),
  ]);
}

export async function applyD1InvoiceFailure(
  db: IAccountDatabase,
  customerId: string,
  subscriptionId: string,
  invoiceId: string
): Promise<{ id: string } | undefined> {
  const observed = await observeD1Subscription(db, subscriptionId, customerId);
  const current = await stripe.subscriptions.retrieve(subscriptionId);
  const currentCustomer =
    typeof current.customer === 'string' ? current.customer : current.customer?.id;
  if (current.id !== subscriptionId || currentCustomer !== customerId)
    throw new Error('Failed Stripe invoice belongs to a different subscription or customer');
  const currentInvoice =
    typeof current.latest_invoice === 'string'
      ? current.latest_invoice
      : current.latest_invoice?.id;
  if (currentInvoice !== invoiceId || !['past_due', 'unpaid'].includes(current.status)) return;
  await writeD1Subscription(db, observed, current, resolveD1Subscription(current));
  return { id: observed.user_id };
}
