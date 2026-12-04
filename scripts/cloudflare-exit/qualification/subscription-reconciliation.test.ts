import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import type Stripe from 'stripe';
import { runD1SubscriptionReconciliation } from '../../../server/cloudflare/subscription-reconciliation';
import {
  observeD1Subscription,
  resolveD1Subscription,
  writeD1Subscription,
} from '../../../server/cloudflare/subscription-sync';
import { stripe } from '../../../server/stripe';
import { applyD1InvoiceFailure } from '../../../server/cloudflare/subscription-invoice';
import { getSubscriptionConfig } from '../../../shared/config/subscription.config';
import { getPriceIndex } from '../../../shared/config/subscription.utils';

test('D1 reconciliation fences parallel runs and preserves source ownership', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default { fetch: () => new Response(null, { status: 404 }) };',
    compatibilityDate: '2024-12-30',
    d1Databases: ['APP_DB'],
  });
  const { list, retrieve } = stripe.subscriptions;
  const hobby = getSubscriptionConfig().plans.find(plan => plan.key === 'hobby')!;
  const originalPrice = hobby.stripePriceId;
  const price = 'price_reconciliation_fixture';
  const priceIndex = getPriceIndex();
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const migration of [
      '0001_webhook_events',
      '0003_credit_projection',
      '0005_account_reads',
      '0025_email_lifecycle',
      '0036_database_retention',
    ]) {
      const schema = await readFile(
        new URL(`../../../d1/migrations/${migration}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        schema
          .split(';')
          .map(part => part.trim())
          .filter(Boolean)
          .map(part => db.prepare(part))
      );
    }
    hobby.stripePriceId = price;
    priceIndex[price] = {
      type: 'plan',
      key: hobby.key,
      name: hobby.name,
      stripePriceId: price,
      priceInCents: hobby.priceInCents,
      currency: hobby.currency,
      credits: hobby.creditsPerCycle,
      maxRollover: hobby.maxRollover ?? null,
    };
    const at = '2026-12-04T08:00:00.000Z';
    const fixture = (id: string, customer: string) =>
      ({
        id,
        customer,
        status: 'active',
        metadata: {},
        cancel_at_period_end: false,
        items: {
          data: [
            {
              price: { id: price },
              current_period_start: 1796371200,
              current_period_end: 1799049600,
            },
          ],
        },
      }) as Stripe.Subscription;
    for (const id of ['drift', 'missing', 'recovers', 'wrong']) {
      const state = id === 'recovers' ? null : 'active';
      await db
        .prepare(
          'INSERT INTO profiles(id,stripe_customer_id,subscription_status,subscription_tier,created_at,updated_at) VALUES (?,?,?,?,?,?)'
        )
        .bind(id, 'cus_' + id, state, state ? 'pro' : null, at, at)
        .run();
      if (state) {
        await db
          .prepare(
            `INSERT INTO subscriptions(id,user_id,status,price_id,current_period_start,current_period_end,created_at,updated_at)
           VALUES (?,?,'active','price_old',?,?,?,?)`
          )
          .bind('sub_' + id, id, at, at, at, at)
          .run();
      }
    }
    stripe.subscriptions.retrieve = async id => {
      if (id === 'sub_missing') {
        throw Object.assign(new Error('not found'), {
          code: 'resource_missing',
          type: 'StripeInvalidRequestError',
          statusCode: 404,
        });
      }
      return fixture(id, 'cus_drift') as never;
    };
    stripe.subscriptions.list = (async () => ({
      data: [fixture('sub_recovers', 'cus_recovers')],
    })) as typeof stripe.subscriptions.list;
    const stale = await observeD1Subscription(db, 'sub_drift', 'cus_drift');
    const runs = await Promise.all(
      Array.from({ length: 4 }, () => runD1SubscriptionReconciliation(db))
    );
    const runner = runs.find(run => run.syncRunId);
    assert.equal(runs.filter(run => run.syncRunId).length, 1);
    assert.equal(runner?.fixed, 3);
    assert.equal(runner?.issues.filter(issue => issue.action === 'failed').length, 1);
    assert.deepEqual(
      (
        await db
          .prepare('SELECT id,subscription_status,subscription_tier FROM profiles ORDER BY id')
          .all()
      ).results,
      [
        { id: 'drift', subscription_status: 'active', subscription_tier: 'hobby' },
        { id: 'missing', subscription_status: 'canceled', subscription_tier: null },
        { id: 'recovers', subscription_status: 'active', subscription_tier: 'hobby' },
        { id: 'wrong', subscription_status: 'active', subscription_tier: 'pro' },
      ]
    );
    const current = fixture('sub_drift', 'cus_drift');
    await assert.rejects(
      writeD1Subscription(db, stale, current, {
        ...resolveD1Subscription(current),
        end: '2027-02-04T08:00:00.000Z',
      }),
      /changed/
    );
    stripe.subscriptions.retrieve = async () =>
      ({ ...current, status: 'past_due', latest_invoice: 'in_current' }) as never;
    assert.equal(await applyD1InvoiceFailure(db, 'cus_drift', 'sub_drift', 'in_stale'), undefined);
    assert.equal(
      await db.prepare("SELECT status FROM subscriptions WHERE id = 'sub_drift'").first('status'),
      'active'
    );
    assert.deepEqual(await applyD1InvoiceFailure(db, 'cus_drift', 'sub_drift', 'in_current'), {
      id: 'drift',
    });
    assert.equal(
      await db.prepare("SELECT status FROM subscriptions WHERE id = 'sub_drift'").first('status'),
      'past_due'
    );
  } finally {
    stripe.subscriptions.list = list;
    stripe.subscriptions.retrieve = retrieve;
    hobby.stripePriceId = originalPrice;
    delete priceIndex[price];
    await runtime.dispose();
  }
});
