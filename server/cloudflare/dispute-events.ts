import type Stripe from 'stripe';
import { stripe } from '@server/stripe';
import type { IAccountDatabase } from './account-database';
import { configuredCreditAuthority } from './credit-authority-binding';

type DisputeStage = 'created' | 'updated' | 'closed';
const stripeId = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : value?.id;

export async function applyD1Dispute(
  db: IAccountDatabase,
  dispute: Stripe.Dispute,
  stage: DisputeStage
): Promise<void> {
  const chargeId = stripeId(dispute.charge);
  if (
    !chargeId ||
    !/^dp_[a-z0-9_]{1,140}$/i.test(dispute.id) ||
    !Number.isSafeInteger(dispute.amount) ||
    dispute.amount <= 0
  )
    throw new Error('Invalid Stripe dispute');

  const charge = await stripe.charges.retrieve(chargeId);
  const customer = stripeId(charge.customer);
  if (charge.id !== chargeId || !customer)
    throw new Error('Stripe dispute charge owner is missing');
  const [profiles] = await db.batch([
    db.prepare('SELECT id FROM profiles WHERE stripe_customer_id=? LIMIT 2').bind(customer),
  ]);
  if (profiles.results.length !== 1)
    throw new Error('Stripe dispute charge must have one account owner');
  const { id: userId } = profiles.results[0] as { id: string };

  let invoice = stripeId((charge as Stripe.Charge & { invoice?: string | Stripe.Invoice }).invoice);
  const paymentIntent = stripeId(charge.payment_intent);
  if (!invoice && paymentIntent) {
    const payments = await stripe.invoicePayments.list({
      payment: { type: 'payment_intent', payment_intent: paymentIntent },
      status: 'paid',
      limit: 2,
    });
    if (payments.data.length === 1 && !payments.has_more)
      invoice = stripeId(payments.data[0].invoice);
  }
  const status = dispute.status === 'won' ? 'won' : stage;
  const time = new Date().toISOString();
  const hold = Math.ceil(dispute.amount / 10);
  const [, audit] = await db.batch([
    db
      .prepare(
        `INSERT INTO dispute_events(id,dispute_id,user_id,charge_id,invoice_id,amount_cents,
        credits_held,status,reason,evidence_due_at,created_at,updated_at)
       SELECT ?,?,p.id,?,?,?,?,?,?,?,?,? FROM profiles p WHERE p.id=? AND p.stripe_customer_id=?
         AND NOT EXISTS(SELECT 1 FROM dispute_events WHERE dispute_id=?)`
      )
      .bind(
        crypto.randomUUID(),
        dispute.id,
        chargeId,
        invoice ?? null,
        dispute.amount,
        hold,
        status,
        dispute.reason ?? null,
        dispute.evidence_details?.due_by
          ? new Date(dispute.evidence_details.due_by * 1000).toISOString()
          : null,
        time,
        time,
        userId,
        customer,
        dispute.id
      ),
    db
      .prepare(
        `SELECT credits_held, invoice_id FROM dispute_events WHERE dispute_id=? AND user_id=? AND charge_id=?
        AND NOT EXISTS(SELECT 1 FROM dispute_events WHERE dispute_id=? AND (user_id<>? OR charge_id IS NOT ?))
        ORDER BY created_at,id LIMIT 1`
      )
      .bind(dispute.id, userId, chargeId, dispute.id, userId, chargeId),
  ]);
  if (!audit.results.length) throw new Error('Stripe dispute charge ownership changed');
  const entry = audit.results[0] as { credits_held: number };
  await db.batch([
    db
      .prepare(
        `UPDATE dispute_events SET status = CASE
         WHEN status='won' OR ?='won' THEN 'won' WHEN status='closed' OR ?='closed' THEN 'closed'
         WHEN status='updated' OR ?='updated' THEN 'updated' ELSE 'created' END,
       invoice_id=coalesce(invoice_id,?),updated_at=?
       WHERE dispute_id=? AND user_id=? AND charge_id=?`
      )
      .bind(status, status, status, invoice ?? null, time, dispute.id, userId, chargeId),
    db
      .prepare(
        `UPDATE profiles SET dispute_status = CASE
         WHEN EXISTS (SELECT 1 FROM dispute_events WHERE user_id=? AND status<>'won') THEN 'pending'
         ELSE 'resolved' END WHERE id=? AND stripe_customer_id=?`
      )
      .bind(userId, userId, customer),
    db
      .prepare(
        `INSERT INTO subscription_retention_events(id,event_key,subscription_id,user_id,event_type,variant,amount_cents)
       SELECT ?,?,e.subscription_id,e.user_id,'chargeback',e.variant,d.amount_cents
       FROM subscription_retention_events e JOIN dispute_events d ON d.id=(
         SELECT id FROM dispute_events WHERE dispute_id=? AND user_id=? AND charge_id=? ORDER BY created_at,id LIMIT 1
       ) AND d.user_id=e.user_id
       WHERE e.event_type='invoice_paid' AND e.event_key='invoice_paid:' || d.invoice_id
       ON CONFLICT(event_key) DO NOTHING`
      )
      .bind(crypto.randomUUID(), 'chargeback:' + dispute.id, dispute.id, userId, chargeId),
  ]);

  if (entry.credits_held > 0) {
    const authority = configuredCreditAuthority<{
      holdDisputedCredits(userId: string, disputeId: string, amount: number): Promise<number>;
      flush(): Promise<void>;
    }>()?.authority;
    if (!authority) throw new Error('Credit authority unavailable for dispute');
    await authority.holdDisputedCredits(userId, dispute.id, entry.credits_held);
    await authority.flush();
  }
}
