import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import type Stripe from 'stripe';
import { stripe } from '../../../server/stripe';
import { getSubscriptionConfig } from '../../../shared/config/subscription.config';
import { getPriceIndex } from '../../../shared/config/subscription.utils';
import { associateD1StripeCustomer } from '../../../server/cloudflare/checkout';
import {
  applyD1SubscriptionDeletion,
  applyD1ScheduleCompletion,
  readD1SubscriptionDeletion,
} from '../../../server/cloudflare/subscription-webhook-state';

test('subscription deletion and schedule completion are owner-scoped and idempotent', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default { fetch: () => new Response(null, { status: 404 }) };',
    compatibilityDate: '2024-12-30',
    d1Databases: ['APP_DB'],
  });
  const retrieve = stripe.subscriptions.retrieve;
  const hobby = getSubscriptionConfig().plans.find(plan => plan.key === 'hobby')!;
  const originalPrice = hobby.stripePriceId;
  const fixturePrice = 'price_hobby_fixture';
  const priceIndex = getPriceIndex();
  try {
    const db = await runtime.getD1Database('APP_DB');
    const schema = await readFile(
      new URL('../../../d1/migrations/0005_account_reads.sql', import.meta.url),
      'utf8'
    );
    await db.batch(
      schema
        .split(';')
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => db.prepare(part))
    );
    const at = '2026-12-04T08:00:00.000Z';
    await db.batch(
      ['owner', 'elsewhere'].map(id =>
        db
          .prepare(
            "INSERT INTO profiles(id,subscription_status,subscription_tier,created_at,updated_at) VALUES (?,'active','pro',?,?)"
          )
          .bind(id, at, at)
      )
    );
    assert.equal(await associateD1StripeCustomer(db, 'owner', 'cus_owner', null), 'cus_owner');
    assert.equal(await associateD1StripeCustomer(db, 'owner', 'cus_late', null), 'cus_owner');
    assert.equal(
      await associateD1StripeCustomer(db, 'elsewhere', 'cus_elsewhere', null),
      'cus_elsewhere'
    );
    await db.batch(
      ['sub_old', 'sub_current'].map(id =>
        db
          .prepare(
            `INSERT INTO subscriptions(id,user_id,status,price_id,current_period_start,
            current_period_end,created_at,updated_at,scheduled_price_id,scheduled_change_date)
           VALUES (?,'owner','active','price_pro',?,?,?,?,'price_starter',?)`
          )
          .bind(id, at, at, at, at, at)
      )
    );
    assert.equal(
      (await readD1SubscriptionDeletion(db, 'cus_elsewhere', 'sub_old'))?.subscription,
      null
    );
    await assert.rejects(
      applyD1SubscriptionDeletion(db, 'elsewhere', 'cus_elsewhere', 'sub_old', at),
      /ownership/
    );
    assert.deepEqual(await applyD1SubscriptionDeletion(db, 'owner', 'cus_owner', 'sub_old', at), {
      changed: true,
      profileReset: false,
    });
    assert.equal(
      await db
        .prepare("SELECT subscription_tier FROM profiles WHERE id='owner'")
        .first('subscription_tier'),
      'pro'
    );
    const repeated = await Promise.all(
      Array.from({ length: 8 }, () =>
        applyD1SubscriptionDeletion(db, 'owner', 'cus_owner', 'sub_current', at)
      )
    );
    assert.deepEqual(
      repeated.filter(row => row.changed),
      [{ changed: true, profileReset: true }]
    );
    assert.deepEqual(
      await db
        .prepare("SELECT subscription_status,subscription_tier FROM profiles WHERE id='owner'")
        .first(),
      { subscription_status: 'canceled', subscription_tier: null }
    );
    assert.deepEqual(
      await db
        .prepare(
          "SELECT status,scheduled_price_id,canceled_at FROM subscriptions WHERE id='sub_current'"
        )
        .first(),
      { status: 'canceled', scheduled_price_id: null, canceled_at: at }
    );

    hobby.stripePriceId = fixturePrice;
    priceIndex[fixturePrice] = {
      type: 'plan',
      key: hobby.key,
      name: hobby.name,
      stripePriceId: fixturePrice,
      priceInCents: hobby.priceInCents,
      currency: hobby.currency,
      credits: hobby.creditsPerCycle,
      maxRollover: hobby.maxRollover ?? null,
    };
    await db.batch([
      db.prepare(
        "UPDATE profiles SET subscription_status='active',subscription_tier='pro' WHERE id='owner'"
      ),
      db
        .prepare(
          `UPDATE subscriptions SET status='active',scheduled_price_id=?,scheduled_change_date=?
         WHERE id='sub_current'`
        )
        .bind(hobby.stripePriceId, at),
    ]);
    const schedule = {
      id: 'sub_sched_fixture',
      status: 'completed',
      subscription: null,
      released_subscription: 'sub_current',
      customer: 'cus_owner',
      phases: [{ start_date: Date.parse(at) / 1000, items: [{ price: hobby.stripePriceId }] }],
    } as Stripe.SubscriptionSchedule;
    let calls = 0;
    stripe.subscriptions.retrieve = async id => {
      calls++;
      return {
        id,
        customer: 'cus_owner',
        status: 'active',
        schedule: null,
        items: { data: [{ price: { id: hobby.stripePriceId } }] },
      } as never;
    };
    await assert.rejects(
      applyD1ScheduleCompletion(db, { ...schedule, customer: 'cus_elsewhere' }),
      /owner/
    );
    await applyD1ScheduleCompletion(db, {
      ...schedule,
      phases: [{ ...schedule.phases[0], start_date: schedule.phases[0].start_date - 60 }],
    });
    assert.equal(calls, 0);
    await Promise.all(Array.from({ length: 5 }, () => applyD1ScheduleCompletion(db, schedule)));
    await applyD1ScheduleCompletion(db, schedule);
    assert.deepEqual(
      await db
        .prepare(
          "SELECT price_id,scheduled_price_id,scheduled_change_date FROM subscriptions WHERE id='sub_current'"
        )
        .first(),
      { price_id: hobby.stripePriceId, scheduled_price_id: null, scheduled_change_date: null }
    );
    assert.equal(
      await db
        .prepare("SELECT subscription_tier FROM profiles WHERE id='owner'")
        .first('subscription_tier'),
      'hobby'
    );
  } finally {
    stripe.subscriptions.retrieve = retrieve;
    hobby.stripePriceId = originalPrice;
    delete priceIndex[fixturePrice];
    await runtime.dispose();
  }
});
