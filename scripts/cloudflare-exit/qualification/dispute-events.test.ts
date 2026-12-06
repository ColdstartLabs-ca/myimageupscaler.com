import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import type Stripe from 'stripe';
import { applyD1Dispute } from '../../../server/cloudflare/dispute-events';
import { stripe } from '../../../server/stripe';

test('D1 and the credit DO converge duplicate and out-of-order disputes on the owned invoice', async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `export { CreditAuthority } from '../../../server/cloudflare/credit-authority.mjs';
        export default { fetch() { return new Response(null, { status: 404 }); } };`,
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    external: ['cloudflare:*'],
  });
  const runtime = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2024-12-30',
    d1Databases: ['APP_DB'],
    durableObjects: { CREDIT_AUTHORITY: { className: 'CreditAuthority', useSQLite: true } },
  });
  const bindings = globalThis as Record<PropertyKey, unknown>;
  const ctx = Symbol.for('__cloudflare-context__');
  const previous = bindings[ctx];
  const retrieve = stripe.charges.retrieve;
  const list = stripe.invoicePayments.list;
  try {
    const db = await runtime.getD1Database('APP_DB');
    const authority = await runtime.getDurableObjectNamespace('CREDIT_AUTHORITY');
    bindings[ctx] = { env: { CREDIT_AUTHORITY: authority, CREDIT_AUTHORITY_NAME: 'disputes' } };
    for (const migration of [
      '0003_credit_projection',
      '0005_account_reads',
      '0044_subscription_retention_measurement',
      '0048_dispute_events',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${migration}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        sql
          .split(';')
          .map(stmt => stmt.trim())
          .filter(Boolean)
          .map(stmt => db.prepare(stmt))
      );
    }
    const owner = '77333333-3333-4333-8333-333333333340';
    const outsider = '77333333-3333-4333-8333-333333333341';
    for (const [id, customer] of [
      [owner, 'cus_owner'],
      [outsider, 'cus_outsider'],
    ]) {
      await db
        .prepare(
          "INSERT INTO profiles(id,stripe_customer_id,created_at,updated_at) VALUES (?,?,datetime('now'),datetime('now'))"
        )
        .bind(id, customer)
        .run();
      await authority.getByName('disputes').importBalances(id, 8, 20);
    }
    await db.batch([
      db
        .prepare(
          `INSERT INTO subscriptions(id,user_id,status,price_id,current_period_start,current_period_end,created_at,updated_at)
         VALUES ('sub_owned',?,'active','price_fixture',datetime('now'),datetime('now','+30 days'),datetime('now'),datetime('now'))`
        )
        .bind(owner),
      db
        .prepare(
          `INSERT INTO subscription_retention_events(id,event_key,subscription_id,user_id,event_type,variant,amount_cents)
         VALUES ('invoice','invoice_paid:in_dispute','sub_owned',?,'invoice_paid','treatment',1900)`
        )
        .bind(owner),
    ]);
    stripe.charges.retrieve = async id =>
      ({
        id,
        customer: { id: id === 'ch_owned' ? 'cus_owner' : 'cus_outsider' },
        payment_intent: 'pi_owned',
      }) as never;
    stripe.invoicePayments.list = (async (input: Stripe.InvoicePaymentListParams) => {
      assert.equal(input.payment?.payment_intent, 'pi_owned');
      return { data: [{ invoice: 'in_dispute' }], has_more: false };
    }) as typeof stripe.invoicePayments.list;
    const opened = {
      id: 'dp_workerd_owned',
      amount: 123,
      charge: 'ch_owned',
      status: 'needs_response',
    } as Stripe.Dispute;
    const won = { ...opened, status: 'won' } as Stripe.Dispute;
    await Promise.all([
      applyD1Dispute(db, won, 'closed'),
      ...Array.from({ length: 5 }, () => applyD1Dispute(db, opened, 'created')),
    ]);
    await applyD1Dispute(db, opened, 'updated');
    await assert.rejects(
      applyD1Dispute(db, { ...opened, charge: 'ch_outsider' }, 'created'),
      /ownership changed/
    );
    assert.deepEqual(
      (await db.prepare('SELECT user_id,status,credits_held,invoice_id FROM dispute_events').all())
        .results,
      [{ user_id: owner, status: 'won', credits_held: 13, invoice_id: 'in_dispute' }]
    );
    assert.deepEqual(
      (await db.prepare('SELECT id,dispute_status FROM profiles ORDER BY id').all()).results,
      [
        { id: owner, dispute_status: 'resolved' },
        { id: outsider, dispute_status: 'none' },
      ]
    );
    assert.deepEqual(
      (
        await db
          .prepare("SELECT user_id,amount FROM credit_transactions WHERE type='clawback'")
          .all()
      ).results,
      [{ user_id: owner, amount: -13 }]
    );
    assert.deepEqual(
      await db
        .prepare('SELECT subscription,purchased FROM credit_balance_projection WHERE user_id=?')
        .bind(owner)
        .first(),
      { subscription: 0, purchased: 15 }
    );
    assert.deepEqual(
      (
        await db
          .prepare(
            "SELECT event_key,user_id,variant,amount_cents FROM subscription_retention_events WHERE event_type='chargeback'"
          )
          .all()
      ).results,
      [
        {
          event_key: 'chargeback:dp_workerd_owned',
          user_id: owner,
          variant: 'treatment',
          amount_cents: 123,
        },
      ]
    );
  } finally {
    bindings[ctx] = previous;
    stripe.charges.retrieve = retrieve;
    stripe.invoicePayments.list = list;
    await runtime.dispose();
  }
});
