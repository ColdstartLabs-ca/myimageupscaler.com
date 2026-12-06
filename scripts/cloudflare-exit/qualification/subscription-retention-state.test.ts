import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';

test('D1 captures cancellation type and fences stale retention mail before delivery', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default { fetch: () => new Response() };',
    compatibilityDate: '2024-12-30',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const name of [
      '0003_credit_projection',
      '0005_account_reads',
      '0025_email_lifecycle',
      '0026_email_delivery_attempt',
      '0044_subscription_retention_measurement',
      '0047_subscription_retention_state',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${name}.sql`, import.meta.url),
        'utf8'
      );
      const statements = name.startsWith('0047') ? sql.split(/;\s*\n(?=CREATE|$)/) : sql.split(';');
      await db.batch(
        statements
          .map(s => s.trim())
          .filter(Boolean)
          .map(s => db.prepare(s))
      );
    }
    const campaign = 'cancelled-period-ending';
    await db
      .prepare(
        `INSERT INTO email_lifecycle_campaigns(id,key,name,category,template_name,email_type,created_at,updated_at)
      VALUES ('campaign',?,'Cancellation','billing','cancelled','marketing',datetime('now'),datetime('now'))`
      )
      .bind(campaign)
      .run();
    for (const owner of ['treatment', 'holdout', 'unmeasured']) {
      await db.batch([
        db
          .prepare(
            `INSERT INTO profiles(id,created_at,updated_at) VALUES (?,datetime('now'),datetime('now'))`
          )
          .bind(owner),
        db
          .prepare(
            `INSERT INTO subscriptions(id,user_id,status,price_id,current_period_start,current_period_end,created_at,updated_at)
           VALUES (?,?,'active','price_pro',datetime('now'),datetime('now','+30 days'),datetime('now'),datetime('now'))`
          )
          .bind('sub_' + owner, owner),
        db
          .prepare(
            `INSERT INTO email_lifecycle_queue(id,campaign_key,user_id,recipient_email,scheduled_for,
          processing_claim_id,processing_claimed_at,created_at,updated_at)
          VALUES (?,?,?,'preview@example.test',datetime('now'),'claimed',datetime('now'),datetime('now'),datetime('now'))`
          )
          .bind('queue_' + owner, campaign, owner),
      ]);
    }
    await db.batch([
      db.prepare(`INSERT INTO subscription_retention_events(id,event_key,subscription_id,user_id,event_type,variant)
        VALUES ('shown','shown:sub_treatment','sub_treatment','treatment','offer_shown','treatment'),
          ('accepted','accepted:sub_treatment:price_hobby','sub_treatment','treatment','offer_accepted','treatment'),
          ('held','holdout:sub_holdout','sub_holdout','holdout','holdout_assigned','holdout')`),
      db.prepare(
        "UPDATE email_lifecycle_queue SET delivery_started_at=datetime('now') WHERE user_id='treatment'"
      ),
      db.prepare(
        "UPDATE subscriptions SET cancel_at_period_end=1 WHERE user_id IN ('treatment','holdout')"
      ),
      db.prepare("UPDATE subscriptions SET status='canceled'"),
      db.prepare("UPDATE subscriptions SET status='canceled'"),
    ]);
    const events = await db
      .prepare(
        `SELECT user_id,event_type,variant FROM subscription_retention_events
      WHERE event_type LIKE '%cancellation%' ORDER BY user_id,event_type`
      )
      .all();
    assert.deepEqual(events.results, [
      { user_id: 'holdout', event_type: 'cancellation_completed', variant: 'holdout' },
      { user_id: 'holdout', event_type: 'cancellation_scheduled', variant: 'holdout' },
      { user_id: 'treatment', event_type: 'later_cancellation', variant: 'treatment' },
      { user_id: 'unmeasured', event_type: 'cancellation_completed', variant: 'holdout' },
    ]);
    assert.deepEqual(
      (
        await db
          .prepare(
            'SELECT user_id,status,reason,processing_claim_id FROM email_lifecycle_queue ORDER BY user_id'
          )
          .all()
      ).results,
      [
        {
          user_id: 'holdout',
          status: 'cancelled',
          reason: 'subscription_cancellation_state_changed',
          processing_claim_id: null,
        },
        { user_id: 'treatment', status: 'pending', reason: null, processing_claim_id: 'claimed' },
        {
          user_id: 'unmeasured',
          status: 'cancelled',
          reason: 'subscription_cancellation_state_changed',
          processing_claim_id: null,
        },
      ]
    );
    await db
      .prepare(
        `INSERT INTO email_lifecycle_queue(id,campaign_key,user_id,recipient_email,scheduled_for,created_at,updated_at)
      VALUES ('late',?,'holdout','preview@example.test',datetime('now'),datetime('now'),datetime('now'))`
      )
      .bind(campaign)
      .run();
    assert.deepEqual(
      await db.prepare("SELECT status,reason FROM email_lifecycle_queue WHERE id='late'").first(),
      { status: 'cancelled', reason: 'subscription_retention_state_changed' }
    );
    await db
      .prepare("UPDATE email_lifecycle_queue SET status='pending',reason=NULL WHERE id='late'")
      .run();
    assert.equal(
      (await db.prepare("SELECT status FROM email_lifecycle_queue WHERE id='late'").first())
        ?.status,
      'cancelled'
    );
  } finally {
    await runtime.dispose();
  }
});
