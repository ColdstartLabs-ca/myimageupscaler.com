import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  beginLifecycleDelivery,
  claimLifecycleDelivery,
  finishLifecycleDelivery,
  lifecycleHealthStops,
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
