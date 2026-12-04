import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { associateD1StripeCustomer } from '../../../server/cloudflare/checkout';
import {
  applyD1SubscriptionDeletion,
  readD1SubscriptionDeletion,
} from '../../../server/cloudflare/subscription-webhook-state';

test('subscription deletion is owner-scoped, atomic and idempotent', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default { fetch: () => new Response(null, { status: 404 }) };',
    compatibilityDate: '2024-12-30',
    d1Databases: ['APP_DB'],
  });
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
  } finally {
    await runtime.dispose();
  }
});
