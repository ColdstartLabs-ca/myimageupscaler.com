import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  enqueueLifecycleDelivery,
  readLifecycleRecipientSignals,
} from '../../../server/cloudflare/email-lifecycle-delivery';

test('D1 recipient signals retain the source policy inputs without materializing transaction history', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const database = await runtime.getD1Database('APP_DB');
    for (const file of [
      '0003_credit_projection',
      '0005_account_reads',
      '0012_native_auth',
      '0025_email_lifecycle',
      '0026_email_delivery_attempt',
      '0027_revenue_recovery_intents',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
        'utf8'
      );
      await database.batch(
        sql
          .split(';')
          .map(statement => statement.trim())
          .filter(Boolean)
          .map(statement => database.prepare(statement))
      );
    }

    const now = new Date('2026-12-04T09:00:00Z');
    const timestamp = now.toISOString();
    await database.batch([
      database
        .prepare(
          "INSERT INTO profiles (id, signup_country, subscription_status, created_at, updated_at) VALUES ('recipient', 'CA', 'canceled', ?, ?)"
        )
        .bind(timestamp, timestamp),
      database
        .prepare(
          "INSERT INTO email_preferences (user_id, product_updates, created_at, updated_at) VALUES ('recipient', 0, ?, ?)"
        )
        .bind(timestamp, timestamp),
      database
        .prepare(
          `INSERT INTO credit_transactions (id,user_id,amount,type,created_at) VALUES
        ('purchase','recipient',5,'purchase',?), ('usage','recipient',-3,'usage',?), ('refund','recipient',1,'refund',?),
        ('other','different',5,'subscription',?)`
        )
        .bind(timestamp, timestamp, timestamp, timestamp),
      database
        .prepare(
          `INSERT INTO email_lifecycle_events (id,user_id,event_type,occurred_at)
        VALUES ('engagement','recipient','clicked',?)`
        )
        .bind(timestamp),
      database
        .prepare(
          `INSERT INTO email_logs (id,user_id,email_type,template_name,recipient_email,status,provider_response,sent_at)
        VALUES ('bounce','recipient','marketing','fixture','synthetic@example.test','failed','{"kind":"permanent_bounce"}',?)`
        )
        .bind(timestamp),
      database
        .prepare(
          `INSERT INTO revenue_recovery_intents
        (id,user_id,audience_key,source,status,first_seen_at,last_seen_at,created_at,updated_at)
        VALUES ('active','recipient','checkout_abandoner','fixture','active',?,?,?,?),
               ('stale','recipient','upgrade_click_no_purchase','fixture','expired',?,?,?,?)`
        )
        .bind(
          timestamp,
          timestamp,
          timestamp,
          timestamp,
          timestamp,
          timestamp,
          timestamp,
          timestamp
        ),
    ]);

    const signals = await readLifecycleRecipientSignals(database, 'recipient', now);
    assert.deepEqual(signals?.customer, {
      signup_country: 'CA',
      subscription_status: 'canceled',
      marketing_emails: 1,
      product_updates: 0,
      low_credit_alerts: 1,
      prior_pack_purchase: 1,
      prior_subscription_transaction: 0,
      credits_consumed: 3,
      email_engaged: 1,
    });
    assert.deepEqual(signals?.intents, [
      { audience_key: 'checkout_abandoner', status: 'active', last_seen_at: timestamp },
    ]);
    assert.deepEqual(signals?.failures, [{ provider_response: '{"kind":"permanent_bounce"}' }]);
    assert.equal(await readLifecycleRecipientSignals(database, 'missing', now), null);

    await database
      .prepare(
        `INSERT INTO email_lifecycle_campaigns (id,key,name,category,template_name,email_type,preference_key,created_at,updated_at)
        VALUES ('general','general','General','fixture','welcome','marketing','marketing_emails',?,?),
               ('product','product','Product','fixture','welcome','marketing','product_updates',?,?)`
      )
      .bind(timestamp, timestamp, timestamp, timestamp)
      .run();
    await database
      .prepare(
        `INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt)
        VALUES ('recipient','Synthetic','synthetic@example.test',1,?,?)`
      )
      .bind(timestamp, timestamp)
      .run();
    const enqueue = {
      userId: 'recipient',
      recipient: 'synthetic@example.test',
      campaign: 'general',
      scheduledFor: now,
      templateData: { userName: 'Fixture' },
      metadata: {},
      reason: null,
      classification: {
        score: 100,
        band: 'high',
        decision: 'keep_high',
        reasons: ['fixture'],
        policyVersion: 'v1',
      } as const,
    };
    assert.equal(
      await enqueueLifecycleDelivery(
        database,
        { ...enqueue, recipient: 'wrong@example.test' },
        now
      ),
      null
    );
    const results = await Promise.all(
      Array.from({ length: 6 }, () => enqueueLifecycleDelivery(database, enqueue, now))
    );
    assert.equal(results.filter(result => result?.created).length, 1);
    assert.equal(new Set(results.map(result => result?.id)).size, 1);
    assert.equal(results[0]?.status, 'pending');
    const optedOut = await enqueueLifecycleDelivery(
      database,
      { ...enqueue, campaign: 'product' },
      now
    );
    assert.equal(optedOut?.status, 'skipped');
    assert.equal(optedOut?.reason, 'suppressed_preference');
    const duplicate = await enqueueLifecycleDelivery(
      database,
      { ...enqueue, campaign: 'product' },
      now
    );
    assert.equal(duplicate?.id, optedOut?.id);
    assert.equal(duplicate?.created, false);
    assert.deepEqual(
      (
        await database
          .prepare(
            `SELECT event_type,count(*) AS count FROM email_lifecycle_events
                WHERE queue_id IN (?,?) GROUP BY event_type ORDER BY event_type`
          )
          .bind(results[0]?.id, optedOut?.id)
          .all()
      ).results,
      [
        { event_type: 'queued', count: 1 },
        { event_type: 'suppressed_preference', count: 1 },
      ]
    );
    assert.equal(
      await enqueueLifecycleDelivery(
        database,
        { ...enqueue, recoveryAudience: 'checkout_abandoner' },
        now
      ),
      null
    );
    await database.batch([
      database
        .prepare(`INSERT INTO profiles (id,created_at,updated_at) VALUES ('recoverer',?,?)`)
        .bind(timestamp, timestamp),
      database
        .prepare(
          `INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt)
        VALUES ('recoverer','Synthetic','recoverer@example.test',1,?,?)`
        )
        .bind(timestamp, timestamp),
      database
        .prepare(
          `INSERT INTO email_preferences (user_id,created_at,updated_at) VALUES ('recoverer',?,?)`
        )
        .bind(timestamp, timestamp),
      database
        .prepare(
          `INSERT INTO revenue_recovery_intents
        (id,user_id,audience_key,source,status,first_seen_at,last_seen_at,created_at,updated_at,
         identity_verified_at,consent_basis,expires_at)
        VALUES ('ready','recoverer','checkout_abandoner','fixture','active',?,?,?,?,?,
         'email_preferences.marketing_emails','2026-12-10T09:00:00.000Z')`
        )
        .bind(timestamp, timestamp, timestamp, timestamp, timestamp),
    ]);
    const recoveryInput = {
      ...enqueue,
      userId: 'recoverer',
      recipient: 'recoverer@example.test',
      recoveryAudience: 'checkout_abandoner',
    };
    const recovery = await Promise.all(
      Array.from({ length: 4 }, () => enqueueLifecycleDelivery(database, recoveryInput, now))
    );
    assert.equal(recovery.filter(result => result?.created).length, 1);
    assert.equal(
      await database
        .prepare("SELECT status FROM revenue_recovery_intents WHERE id='ready'")
        .first('status'),
      'queued'
    );
  } finally {
    await runtime.dispose();
  }
});
