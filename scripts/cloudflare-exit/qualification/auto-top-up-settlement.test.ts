import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import type Stripe from 'stripe';
import {
  settleD1AutoTopUpFailure,
  settleD1AutoTopUpSuccess,
} from '../../../server/cloudflare/auto-top-up-settlement';
import { stripe } from '../../../server/stripe';

test('top-up settlement binds provider ownership and links a single real DO grant', async () => {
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
  const cancel = stripe.paymentIntents.cancel;
  try {
    const db = await runtime.getD1Database('APP_DB');
    const authority = await runtime.getDurableObjectNamespace('CREDIT_AUTHORITY');
    bindings[ctx] = { env: { CREDIT_AUTHORITY: authority, CREDIT_AUTHORITY_NAME: 'settlement' } };
    for (const migration of [
      '0003_credit_projection',
      '0005_account_reads',
      '0040_checkout_auto_top_up',
      '0041_auto_top_up_attempts',
      '0042_auto_top_up_provider_owner',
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
    const userId = '77333333-3333-4333-8333-333333333340';
    const at = '2026-12-04T08:00:00.000Z';
    await db
      .prepare(
        "INSERT INTO profiles (id, stripe_customer_id, created_at, updated_at) VALUES (?, 'cus_here', ?, ?)"
      )
      .bind(userId, at, at)
      .run();
    await authority.getByName('settlement').importBalances(userId, 1, 2);
    await db
      .prepare(
        `INSERT INTO auto_top_up_settings
         (user_id, enabled, threshold_credits, pack_key, stripe_price_id, stripe_customer_id, consent_version,
          consented_at, charge_claim_id, charge_claimed_at)
       VALUES (?,1,3,'small','price_small','cus_here','consent-1',?,'attempt-paid',?)`
      )
      .bind(userId, at, at)
      .run();
    const seed = (attempt: string, id: string) =>
      db
        .prepare(
          `INSERT INTO auto_top_up_attempts
         (id, user_id, idempotency_key, starting_balance, status, stripe_payment_intent_id,
          amount_cents, currency, pack_key, credits, stripe_customer_id)
       VALUES (?,?,?,0,'payment_pending',?,499,'usd','small',50,'cus_here')`
        )
        .bind(attempt, userId, 'key-' + attempt, id)
        .run();
    const paid = {
      id: 'pi_paid',
      customer: 'cus_here',
      amount: 499,
      currency: 'usd',
      amount_received: 499,
      status: 'succeeded',
      metadata: { auto_top_up_pack_key: 'small' },
    } as Stripe.PaymentIntent;

    await seed('attempt-paid', paid.id);
    await assert.rejects(
      settleD1AutoTopUpSuccess(db, { ...paid, customer: 'cus_wrong' }, userId, 'attempt-paid'),
      /customer mismatch/
    );
    assert.equal(
      (
        await Promise.all(
          Array.from({ length: 5 }, () =>
            settleD1AutoTopUpSuccess(db, paid, userId, 'attempt-paid')
          )
        )
      ).filter(result => result.fresh).length,
      1
    );
    assert.deepEqual(
      await db
        .prepare(
          `SELECT a.status, t.amount, t.reference_id FROM auto_top_up_attempts a
         JOIN credit_transactions t ON t.id = a.credited_transaction_id WHERE a.id = 'attempt-paid'`
        )
        .first(),
      { status: 'succeeded', amount: 50, reference_id: 'auto_top_up:pi_paid' }
    );
    assert.deepEqual(
      await db
        .prepare('SELECT charge_claim_id, consecutive_failures FROM auto_top_up_settings')
        .first(),
      { charge_claim_id: null, consecutive_failures: 0 }
    );

    const failed = {
      ...paid,
      id: 'pi_failed',
      status: 'requires_payment_method',
    } as Stripe.PaymentIntent;
    await seed('attempt-failed', failed.id);
    await db
      .prepare(
        "UPDATE auto_top_up_settings SET charge_claim_id = 'attempt-failed', consecutive_failures = 2"
      )
      .run();
    stripe.paymentIntents.cancel = async () => ({ ...failed, status: 'canceled' }) as never;
    const failures = await Promise.all(
      Array.from({ length: 5 }, () =>
        settleD1AutoTopUpFailure(db, failed, userId, 'attempt-failed', 'declined')
      )
    );
    assert.deepEqual(
      failures.filter(value => value !== null),
      [3]
    );
    assert.deepEqual(
      await db
        .prepare('SELECT charge_claim_id, consecutive_failures, enabled FROM auto_top_up_settings')
        .first(),
      { charge_claim_id: null, consecutive_failures: 3, enabled: 0 }
    );
    assert.deepEqual(
      await db
        .prepare(
          "SELECT status, failure_notification_pending FROM auto_top_up_attempts WHERE id = 'attempt-failed'"
        )
        .first(),
      { status: 'failed', failure_notification_pending: 1 }
    );
    assert.equal(
      await db
        .prepare("SELECT count(*) AS count FROM credit_transactions WHERE type = 'purchase'")
        .first('count'),
      1
    );
  } finally {
    stripe.paymentIntents.cancel = cancel;
    if (previous === undefined) delete bindings[ctx];
    else bindings[ctx] = previous;
    await runtime.dispose();
  }
});
