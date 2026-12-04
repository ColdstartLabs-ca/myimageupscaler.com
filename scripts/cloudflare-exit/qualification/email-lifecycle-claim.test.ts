import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { convertRecoveryIntents } from '../../../server/cloudflare/revenue-recovery-intents';
import {
  beginLifecycleDelivery,
  claimLifecycleDelivery,
  finishLifecycleDelivery,
  lifecycleHealthStops,
  recordLifecycleClick,
  recordLifecyclePurchase,
} from '../../../server/cloudflare/email-lifecycle-delivery';

test('D1 admits only eligible email claims and enforces the daily cap across concurrent owners', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const file of [
      '0005_account_reads',
      '0025_email_lifecycle',
      '0026_email_delivery_attempt',
      '0027_revenue_recovery_intents',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        sql
          .split(';')
          .map(part => part.trim())
          .filter(Boolean)
          .map(part => db.prepare(part))
      );
    }
    const time = new Date('2026-12-04T12:30:00.000Z');
    const now = time.toISOString();
    await db.batch(
      ['marketing', 'transactional'].map(type =>
        db
          .prepare(
            `INSERT INTO email_lifecycle_campaigns
             (id, key, name, category, template_name, email_type, preference_key, created_at, updated_at)
           VALUES (?, ?, 'Campaign', 'fixture', 'fixture', ?, 'marketing_emails', ?, ?)`
          )
          .bind(type, type, type, now, now)
      )
    );
    async function add(id: string, type = 'marketing', decision: string | null = 'keep_high') {
      const owner = crypto.randomUUID();
      await db.batch([
        db
          .prepare('INSERT INTO profiles (id, created_at, updated_at) VALUES (?, ?, ?)')
          .bind(owner, now, now),
        db
          .prepare(
            `INSERT INTO email_lifecycle_queue
             (id, campaign_key, user_id, recipient_email, scheduled_for, created_at, updated_at,
              recipient_value_policy_version, recipient_value_decision)
           VALUES (?, ?, ?, 'synthetic@example.test', ?, ?, ?, 'v1', ?)`
          )
          .bind(id, type, owner, now, now, now, decision),
      ]);
      return owner;
    }
    await add('first');
    await add('second');
    const optedOut = await add('opted-out');
    await add('unclassified', 'marketing', null);
    await add('transactional', 'transactional', null);
    await db
      .prepare(
        'INSERT INTO email_preferences (user_id, marketing_emails, created_at, updated_at) VALUES (?, 0, ?, ?)'
      )
      .bind(optedOut, now, now)
      .run();
    for (const id of ['opted-out', 'unclassified']) {
      assert.deepEqual(await claimLifecycleDelivery(db, id, time, 1), { status: 'not_claimed' });
    }

    const results = await Promise.all(
      ['first', 'second'].map(id => claimLifecycleDelivery(db, id, time, 1))
    );
    assert.deepEqual(results.map(result => result.status).sort(), [
      'capacity_exhausted',
      'claimed',
    ]);
    const index = results.findIndex(result => result.status === 'claimed');
    const winner = results[index];
    if (winner.status !== 'claimed') throw new Error('Missing winning claim');
    const winnerId = ['first', 'second'][index];
    const otherId = ['first', 'second'][1 - index];
    assert.deepEqual(await claimLifecycleDelivery(db, winnerId, time, 1), {
      status: 'not_claimed',
    });
    assert.equal(await finishLifecycleDelivery(db, winnerId, 'stale', 'sent', time), false);
    assert.equal(await beginLifecycleDelivery(db, winnerId, winner.claimId, time), true);
    const later = new Date(time.getTime() + 11 * 60_000);
    assert.deepEqual(await claimLifecycleDelivery(db, winnerId, later, 1), {
      status: 'not_claimed',
    });
    assert.deepEqual(await claimLifecycleDelivery(db, otherId, later, 1), {
      status: 'capacity_exhausted',
    });
    assert.equal(await beginLifecycleDelivery(db, winnerId, winner.claimId, later), false);
    assert.equal(
      await finishLifecycleDelivery(db, winnerId, winner.claimId, 'sent', later, undefined, {
        messageId: 'synthetic-delivery-receipt',
      }),
      true
    );
    const audit = await db
      .prepare('SELECT queue_id, event_type, metadata FROM email_lifecycle_events')
      .first();
    assert.deepEqual(audit, {
      queue_id: winnerId,
      event_type: 'sent',
      metadata: '{"messageId":"synthetic-delivery-receipt"}',
    });
    assert.equal(await finishLifecycleDelivery(db, winnerId, winner.claimId, 'sent', time), false);
    assert.deepEqual(await claimLifecycleDelivery(db, otherId, time, 1), {
      status: 'capacity_exhausted',
    });
    const winnerOwner = await db
      .prepare('SELECT user_id FROM email_lifecycle_queue WHERE id = ?')
      .bind(winnerId)
      .first('user_id');
    await db
      .prepare(
        `INSERT INTO email_lifecycle_queue
        (id, campaign_key, user_id, recipient_email, scheduled_for, created_at, updated_at)
        VALUES ('follow-up', 'transactional', ?, 'synthetic@example.test', ?, ?, ?)`
      )
      .bind(winnerOwner, now, now, now)
      .run();
    assert.equal(await recordLifecycleClick(db, otherId, '/upscale', later), null);
    assert.equal(
      (await recordLifecycleClick(db, winnerId, '/upscale', later))?.userId,
      winnerOwner
    );
    const { results: clickEvents } = await db
      .prepare(
        `SELECT event_type, metadata FROM email_lifecycle_events
                WHERE queue_id = ? AND event_type IN ('clicked', 'returned') ORDER BY event_type`
      )
      .bind(winnerId)
      .all();
    assert.deepEqual(clickEvents, [
      { event_type: 'clicked', metadata: '{"cta_destination":"/upscale"}' },
      { event_type: 'returned', metadata: '{"cta_destination":"/upscale"}' },
    ]);
    const { results: affected } = await db
      .prepare('SELECT id, status FROM email_lifecycle_queue WHERE id IN (?, ?, ?) ORDER BY id')
      .bind('follow-up', otherId, winnerId)
      .all();
    assert.deepEqual(Object.fromEntries(affected.map(row => [row.id, row.status])), {
      'follow-up': 'cancelled',
      [winnerId]: 'sent',
      [otherId]: 'pending',
    });
    assert.ok(typeof winnerOwner === 'string');
    const purchaseMetadata = { sessionId: 'cs_test_attributed', amountCents: 412 };
    const purchase = await Promise.all(
      Array.from({ length: 4 }, () =>
        recordLifecyclePurchase(db, winnerOwner, purchaseMetadata, later)
      )
    );
    assert.deepEqual(purchase.filter(Boolean), ['marketing']);
    const purchases = await db
      .prepare(
        `SELECT queue_id, metadata FROM email_lifecycle_events
                WHERE event_type = 'purchased_after_email'`
      )
      .all();
    assert.deepEqual(purchases.results, [
      { queue_id: winnerId, metadata: JSON.stringify(purchaseMetadata) },
    ]);
    assert.equal(
      await recordLifecyclePurchase(
        db,
        winnerOwner,
        { sessionId: 'cs_test_too_late' },
        new Date(later.getTime() + 8 * 86400_000)
      ),
      null
    );
    await db
      .prepare(
        `INSERT INTO revenue_recovery_intents
        (id, user_id, audience_key, source, status, context, first_seen_at, last_seen_at, created_at, updated_at)
        VALUES ('intent', ?, 'checkout_abandoner', 'fixture', 'queued', '{"obsolete":1}', ?, ?, ?, ?)`
      )
      .bind(winnerOwner, now, now, now, now)
      .run();
    const conversion = {
      purchase_type: 'credit_pack',
      stripe_checkout_session_id: 'cs_test_attributed',
    };
    const converted = await Promise.all(
      Array.from({ length: 4 }, () =>
        convertRecoveryIntents(db, winnerOwner, conversion, ['marketing'], later)
      )
    );
    assert.equal(
      converted.reduce((total, count) => total + count, 0),
      1
    );
    assert.deepEqual(
      await db
        .prepare(
          "SELECT status, context, converted_at FROM revenue_recovery_intents WHERE id = 'intent'"
        )
        .first(),
      {
        status: 'converted',
        context: JSON.stringify({ conversion }),
        converted_at: later.toISOString(),
      }
    );
    const firstAttempt = await claimLifecycleDelivery(db, 'transactional', time, 1);
    assert.equal(firstAttempt.status, 'claimed');
    const reclaimed = await claimLifecycleDelivery(db, 'transactional', later, 1);
    assert.equal(reclaimed.status, 'claimed');
    if (firstAttempt.status !== 'claimed') throw new Error('Missing first claim');
    assert.equal(
      await beginLifecycleDelivery(db, 'transactional', firstAttempt.claimId, later),
      false
    );
    assert.equal(await lifecycleHealthStops(db, now), false);
    await db
      .prepare(
        `INSERT INTO email_lifecycle_events (id, event_type, metadata, occurred_at)
       VALUES ('synthetic-block', 'failed', '{"classification":"provider_blocked"}', ?)`
      )
      .bind(now)
      .run();
    assert.equal(await lifecycleHealthStops(db, now), true);
  } finally {
    await runtime.dispose();
  }
});
