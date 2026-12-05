import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { stripe } from '../../../server/stripe';
import {
  readD1AcceptedRetention,
  readD1RetentionTreatment,
} from '../../../server/cloudflare/subscription-retention';
import { changeD1Subscription } from '../../../server/cloudflare/subscription-plan-change';
import { getPlanForPriceId } from '../../../shared/config/stripe';
import { getPriceIndex } from '../../../shared/config/subscription.utils';
import { getSubscriptionConfig } from '../../../shared/config/subscription.config';

test('D1 schedules one owned downgrade while competing requests hold no Stripe authority', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default { fetch: () => new Response() };',
    compatibilityDate: '2024-12-30',
    d1Databases: ['APP_DB'],
  });
  const { retrieve } = stripe.subscriptions;
  const { create, update } = stripe.subscriptionSchedules;
  const prices = getPriceIndex();
  const catalog = getSubscriptionConfig().plans.filter(plan => ['hobby', 'pro'].includes(plan.key));
  const original = catalog.map(plan => plan.stripePriceId);
  try {
    for (const plan of catalog) {
      const price = 'price_plan_' + plan.key;
      plan.stripePriceId = price;
      prices[price] = {
        type: 'plan',
        key: plan.key,
        name: plan.name,
        stripePriceId: price,
        priceInCents: plan.priceInCents,
        currency: plan.currency,
        credits: plan.creditsPerCycle,
        maxRollover: plan.maxRollover ?? null,
      };
    }
    const db = await runtime.getD1Database('APP_DB');
    for (const name of [
      '0003_credit_projection',
      '0005_account_reads',
      '0044_subscription_retention_measurement',
      '0045_subscription_plan_change_claims',
      '0046_subscription_retention_rollout',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${name}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        sql
          .split(';')
          .map(s => s.trim())
          .filter(Boolean)
          .map(s => db.prepare(s))
      );
    }
    const start = Math.floor(Date.now() / 1000);
    const end = start + 86400;
    const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
    await db.batch([
      db.prepare(
        "INSERT INTO profiles(id,stripe_customer_id,created_at,updated_at) VALUES ('owner','cus_plan',datetime('now'),datetime('now')),('outsider','cus_other',datetime('now'),datetime('now'))"
      ),
      db
        .prepare(
          `INSERT INTO subscriptions(id,user_id,status,price_id,current_period_start,current_period_end,created_at,updated_at)
        VALUES ('sub_plan','owner','active','price_plan_pro',?,?,datetime('now'),datetime('now'))`
        )
        .bind(iso(start), iso(end)),
    ]);

    let cancel = true;
    let wrongResponse = false;
    let creates = 0;
    let updates = 0;
    let signalStarted!: () => void;
    let resumeUpdate!: () => void;
    const started = new Promise<void>(resolve => {
      signalStarted = resolve;
    });
    const continueUpdate = new Promise<void>(resolve => {
      resumeUpdate = resolve;
    });
    const schedule = {
      id: 'sub_sched_plan',
      customer: 'cus_plan',
      subscription: 'sub_plan',
      current_phase: { start_date: start, end_date: end },
    };
    stripe.subscriptions.retrieve = async () =>
      ({
        id: 'sub_plan',
        customer: 'cus_plan',
        status: 'active',
        cancel_at_period_end: cancel,
        items: {
          data: [
            {
              id: 'si_plan',
              price: { id: 'price_plan_pro' },
              current_period_start: start,
              current_period_end: end,
            },
          ],
        },
      }) as never;
    stripe.subscriptionSchedules.create = async (input, options) => {
      creates++;
      assert.equal(input?.from_subscription, 'sub_plan');
      // The key binds the D1 row version: cancelling a schedule bumps updated_at, so a re-schedule
      // within Stripe's 24h replay window cannot return the released schedule.
      const version = await db.prepare('SELECT updated_at FROM subscriptions').first('updated_at');
      assert.equal(
        options?.idempotencyKey,
        `plan-change:sub_plan:price_plan_pro:price_plan_hobby:${iso(start)}:${version}:create`
      );
      return schedule as never;
    };
    stripe.subscriptionSchedules.update = async (id, input) => {
      updates++;
      assert.equal(id, schedule.id);
      assert.equal(input.phases?.[0].end_date, end);
      assert.equal(input.phases?.[1].items[0].price, 'price_plan_hobby');
      signalStarted();
      await continueUpdate;
      return {
        ...schedule,
        customer: wrongResponse ? 'cus_other' : schedule.customer,
        phases: [{ start_date: end, items: [{ price: 'price_plan_hobby' }] }],
      } as never;
    };

    const target = getPlanForPriceId('price_plan_hobby')!;
    const change = (owner = 'owner') => changeD1Subscription(db, owner, target, 'price_plan_hobby');
    await assert.rejects(change('outsider'), { code: 'NO_ACTIVE_SUBSCRIPTION' });
    await assert.rejects(change(), /pending cancellation/);
    cancel = false;
    const first = change();
    await Promise.race([started, first]);
    const competing = await Promise.allSettled(Array.from({ length: 4 }, () => change()));
    assert.ok(
      competing.every(
        result => result.status === 'rejected' && result.reason.code === 'PLAN_CHANGE_CONFLICT'
      )
    );
    resumeUpdate();
    assert.equal((await first).effective_date, iso(end));
    assert.deepEqual([creates, updates], [1, 1]);
    const saved = () =>
      db.prepare('SELECT scheduled_price_id,scheduled_change_date FROM subscriptions').first();
    assert.deepEqual(await saved(), {
      scheduled_price_id: 'price_plan_hobby',
      scheduled_change_date: iso(end),
    });
    const measure = {
      subscriptionId: 'sub_plan',
      currentPriceId: 'price_plan_pro',
      targetPriceId: 'price_plan_hobby',
      reason: 'too_expensive' as const,
      currentMonthlyCents: 4900,
      targetMonthlyCents: 1900,
    };
    assert.equal(await readD1AcceptedRetention(db, 'owner', measure), null);
    await assert.rejects(
      changeD1Subscription(db, 'owner', target, 'price_plan_hobby', measure),
      /different change/
    );
    await db.batch([
      db.prepare('UPDATE subscriptions SET scheduled_price_id=NULL,scheduled_change_date=NULL'),
      db.prepare(
        "INSERT INTO subscription_retention_events(id,event_key,subscription_id,user_id,event_type,variant,occurred_at) VALUES ('old','holdout:sub_plan','sub_plan','owner','holdout_assigned','holdout','2026-06-01T00:00:00Z')"
      ),
    ]);
    assert.equal(await readD1RetentionTreatment(db, 'owner', measure, false), false);
    await db
      .prepare('INSERT INTO subscription_retention_rollout(id,treatment_percent) VALUES (1,100)')
      .run();
    assert.equal(await readD1RetentionTreatment(db, 'outsider', measure, true), false);
    assert.deepEqual(
      await Promise.all(
        Array.from({ length: 5 }, () => readD1RetentionTreatment(db, 'owner', measure, true))
      ),
      [true, true, true, true, true]
    );
    await db.prepare('UPDATE subscription_retention_rollout SET enabled=0').run();
    assert.equal(await readD1RetentionTreatment(db, 'owner', measure, false), true);
    assert.equal(
      (await changeD1Subscription(db, 'owner', target, 'price_plan_hobby', measure)).effective_date,
      iso(end)
    );
    assert.equal(await readD1AcceptedRetention(db, 'owner', measure), iso(end));
    assert.equal(await readD1AcceptedRetention(db, 'outsider', measure), null);
    assert.deepEqual(
      (
        await db
          .prepare(
            'SELECT event_type, variant FROM subscription_retention_events ORDER BY event_type'
          )
          .all()
      ).results,
      [
        { event_type: 'holdout_assigned', variant: 'holdout' },
        { event_type: 'offer_accepted', variant: 'treatment' },
        { event_type: 'offer_shown', variant: 'treatment' },
      ]
    );
    wrongResponse = true;
    await assert.rejects(change(), /did not confirm/);
    assert.deepEqual(await saved(), {
      scheduled_price_id: 'price_plan_hobby',
      scheduled_change_date: iso(end),
    });
  } finally {
    stripe.subscriptions.retrieve = retrieve;
    stripe.subscriptionSchedules.create = create;
    stripe.subscriptionSchedules.update = update;
    catalog.forEach((plan, index) => {
      plan.stripePriceId = original[index];
      delete prices['price_plan_' + plan.key];
    });
    await runtime.dispose();
  }
});
