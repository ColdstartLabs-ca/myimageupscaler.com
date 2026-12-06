// Owner-approved support repair: grant renewal credits that a paid Stripe invoice never granted.
// Before 2026-12-05 the invoice webhook read only Invoice.subscription, which Stripe API
// 2025-03-31.basil and later omit, so paid renewals completed with no grant. Each case is pinned
// to one account, subscription and invoice list. A grant uses the webhook's own reference
// (invoice_<id>) through CreditAuthority.applySubscriptionInvoice, so a rerun or a later webhook
// replay of the same invoice adds nothing.
// ponytail: cases are code constants; a fleet backfill needs per-account entitlement audits first.
import { isOperator } from './cutover-operator.mjs';

export const supportRepairs = {
  'taire-20261206': {
    stripeAccount: 'acct_1TPoZG17DctxcZv2',
    userId: '04aa8e57-4f00-4bb2-8854-1902c62c12b6',
    customerId: 'cus_VBdXnWljdVSDPc',
    subscriptionId: 'sub_1UBnvu17DctxcZv2yG9XXngI',
    priceId: 'price_1TPot017DctxcZv2c2DslVnu',
    amountPaid: 4900,
    currency: 'usd',
    plan: { credits: 1000, maxRollover: 6000, expirationMode: 'never', name: 'Professional' },
    invoices: [
      'in_1UMgEl17DctxcZv2bU20oGa9',
      'in_1UXv1817DctxcZv2Z5CIHXbG',
      'in_1UinIo17DctxcZv2jvXIlU9R',
    ],
    goodwill: {
      amount: 10,
      reference: 'support_goodwill_taire_20261206',
      description: 'Support goodwill: 10 extra credits for missed renewal credits (December 2026)',
    },
  },
};

// Throws unless the invoice is the paid, unrefunded, non-prorated renewal the case names.
export function assertRepairInvoice(invoice, repair, invoiceId) {
  const lines = invoice?.lines?.data ?? [];
  const checks = {
    id: invoice?.id === invoiceId,
    paid: invoice?.status === 'paid' && invoice?.amount_remaining === 0,
    livemode: invoice?.livemode === true,
    renewal: invoice?.billing_reason === 'subscription_cycle',
    customer: invoice?.customer === repair.customerId,
    subscription: invoice?.parent?.subscription_details?.subscription === repair.subscriptionId,
    amount: invoice?.amount_paid === repair.amountPaid && invoice?.currency === repair.currency,
    unrefunded: (invoice?.post_payment_credit_notes_amount ?? 0) === 0,
    price:
      lines.length === 1 &&
      lines[0]?.pricing?.price_details?.price === repair.priceId &&
      lines[0]?.parent?.subscription_item_details?.proration === false,
  };
  const failed = Object.keys(checks).filter(key => !checks[key]);
  if (failed.length) throw new Error(`Invoice ${invoiceId} failed checks: ${failed.join(', ')}`);
}

// Throws unless the invoice's only paid charge is settled, unrefunded and undisputed.
export function assertRepairCharge(payments, charge, repair, invoiceId) {
  const paid = (payments?.data ?? []).filter(payment => payment.status === 'paid');
  const checks = {
    onePayment: paid.length === 1 && payments?.has_more === false,
    charge:
      charge?.object === 'charge' &&
      charge.status === 'succeeded' &&
      charge.customer === repair.customerId &&
      charge.amount === repair.amountPaid &&
      charge.currency === repair.currency,
    chargeUnrefunded: charge?.refunded === false && charge?.amount_refunded === 0,
    undisputed: charge?.disputed === false,
  };
  const failed = Object.keys(checks).filter(key => !checks[key]);
  if (failed.length) throw new Error(`Invoice ${invoiceId} failed checks: ${failed.join(', ')}`);
}

async function stripeGet(env, path) {
  const response = await fetch('https://api.stripe.com/v1/' + path, {
    // Pinned: the checks read basil+ fields (Invoice.parent, line pricing).
    headers: {
      authorization: 'Bearer ' + env.STRIPE_SECRET_KEY,
      'stripe-version': '2026-04-22.dahlia',
    },
  });
  if (!response.ok)
    throw new Error(`Stripe ${path.split('/')[0]} lookup failed (${response.status})`);
  return response.json();
}

export async function runSupportRepair(env, caseId, { dryRun = false } = {}) {
  const repair = supportRepairs[caseId];
  if (!repair) throw new Error('Unknown support repair case');
  if (!env.STRIPE_SECRET_KEY) throw new Error('Stripe is not configured');

  const account = await stripeGet(env, 'account');
  if (account.id !== repair.stripeAccount) throw new Error('Unexpected Stripe account');
  for (const invoiceId of repair.invoices) {
    assertRepairInvoice(await stripeGet(env, 'invoices/' + invoiceId), repair, invoiceId);
    const payments = await stripeGet(env, 'invoice_payments?invoice=' + invoiceId);
    const intent = payments?.data?.find(payment => payment.status === 'paid')?.payment
      ?.payment_intent;
    const intentId = typeof intent === 'string' ? intent : intent?.id;
    const charge = /^pi_[A-Za-z0-9]+$/.test(intentId ?? '')
      ? (await stripeGet(env, `payment_intents/${intentId}?expand[]=latest_charge`)).latest_charge
      : null;
    assertRepairCharge(payments, charge, repair, invoiceId);
  }
  const owner = await env.APP_DB.prepare(
    `SELECT p.id FROM profiles p JOIN subscriptions s ON s.user_id = p.id
     WHERE p.id = ? AND p.stripe_customer_id = ? AND s.id = ?`
  )
    .bind(repair.userId, repair.customerId, repair.subscriptionId)
    .first();
  if (!owner) throw new Error('Account, customer and subscription do not match');

  const authority = env.CREDIT_AUTHORITY.getByName(env.CREDIT_AUTHORITY_NAME);
  const before = await authority.readBalancePools(repair.userId);
  if (dryRun) return { caseId, dryRun: true, before };

  const invoices = [];
  for (const invoiceId of repair.invoices) {
    const { credits, maxRollover, expirationMode, name } = repair.plan;
    const result = await authority.applySubscriptionInvoice(
      repair.userId,
      'invoice_' + invoiceId,
      credits,
      maxRollover,
      expirationMode,
      name
    );
    invoices.push({ invoiceId, reference: 'invoice_' + invoiceId, ...result });
  }
  const { amount, reference, description } = repair.goodwill;
  const purchasedAfterGoodwill = await authority.addPurchasedCredits(
    repair.userId,
    amount,
    reference,
    description
  );
  await authority.flush();
  return {
    caseId,
    before,
    invoices,
    goodwill: { reference, amount, purchasedAfterGoodwill },
    after: await authority.readBalancePools(repair.userId),
  };
}

export async function handleSupportRepair(request, env) {
  if (request.method !== 'POST' || !env.CUTOVER_OPERATOR_TOKEN)
    return new Response(null, { status: 404 });
  if (!(await isOperator(request, env.CUTOVER_OPERATOR_TOKEN)))
    return new Response(null, { status: 401 });
  const body = await request.json().catch(() => null);
  if (
    typeof body?.caseId !== 'string' ||
    !Object.hasOwn(supportRepairs, body.caseId) ||
    (body.dryRun !== undefined && typeof body.dryRun !== 'boolean')
  )
    return new Response(null, { status: 400 });
  try {
    return Response.json(
      await runSupportRepair(env, body.caseId, { dryRun: body.dryRun === true }),
      {
        headers: { 'cache-control': 'no-store' },
      }
    );
  } catch (error) {
    return Response.json({ error: error.message }, { status: 409 });
  }
}
