import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { D1WebhookEvents } from '../../../server/cloudflare/webhook-events.mjs';

test('D1 preserves Stripe receipt identity and admits one processor per event', async () => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await mf.getD1Database('APP_DB');
    const migration = await readFile(
      new URL('../../../d1/migrations/0001_webhook_events.sql', import.meta.url),
      'utf8'
    );
    await db.batch(
      migration
        .split(';')
        .map(sql => sql.trim())
        .filter(Boolean)
        .map(sql => db.prepare(sql))
    );
    const receipts = new D1WebhookEvents(db);
    const event = { id: 'evt_test', type: 'invoice.paid', data: { object: { id: 'in_test' } } };

    const claims = await Promise.all(
      Array.from({ length: 20 }, () => receipts.checkAndClaimEvent(event.id, event.type, event))
    );
    assert.equal(claims.filter(claim => claim.isNew).length, 1);
    assert.equal(claims.filter(claim => claim.existingStatus === 'processing').length, 19);

    await receipts.markEventCompleted(event.id);
    await receipts.markEventFailed(event.id, 'duplicate terminal update');
    assert.deepEqual(await receipts.checkAndClaimEvent(event.id, 'different', {}), {
      isNew: false,
      existingStatus: 'completed',
    });
    const row = await db
      .prepare('SELECT * FROM webhook_events WHERE event_id = ?')
      .bind(event.id)
      .first();
    assert.match(row.id, /^[0-9a-f-]{36}$/);
    assert.equal(row.event_type, event.type);
    assert.deepEqual(JSON.parse(row.payload), event);
    assert.ok(row.completed_at);
    assert.equal(row.updated_at, row.completed_at);

    await receipts.checkAndClaimEvent('evt_failed', event.type, event);
    await receipts.markEventFailed('evt_failed', 'provider temporarily unavailable');
    assert.deepEqual(
      await db
        .prepare(
          'SELECT status, recoverable, error_message, last_retry_at FROM webhook_events WHERE event_id = ?'
        )
        .bind('evt_failed')
        .first(),
      {
        status: 'failed',
        recoverable: 1,
        error_message: 'provider temporarily unavailable',
        last_retry_at: null,
      }
    );

    await receipts.checkAndClaimEvent('evt_unsupported', 'unknown.event', event);
    await receipts.markEventUnrecoverable('evt_unsupported', 'unknown.event');
    assert.deepEqual(
      await db
        .prepare('SELECT status, recoverable, error_message FROM webhook_events WHERE event_id = ?')
        .bind('evt_unsupported')
        .first(),
      {
        status: 'unrecoverable',
        recoverable: 0,
        error_message: 'Unhandled event type: unknown.event',
      }
    );

    await assert.rejects(receipts.checkAndClaimEvent('evt_invalid', event.type, undefined));
    assert.equal(
      await db
        .prepare('SELECT id FROM webhook_events WHERE event_id = ?')
        .bind('evt_invalid')
        .first(),
      null
    );

    await db
      .prepare(
        "INSERT INTO webhook_events (id, event_id, event_type, status) VALUES (?, ?, ?, 'failed')"
      )
      .bind('31554c0e-ba89-4e09-ac2d-f647d6c61019', 'evt_legacy', 'invoice.payment_failed')
      .run();
    assert.deepEqual(await receipts.checkAndClaimEvent('evt_legacy', event.type, event), {
      isNew: false,
      existingStatus: 'failed',
    });
    assert.equal(
      await db
        .prepare('SELECT id FROM webhook_events WHERE event_id = ?')
        .bind('evt_legacy')
        .first('id'),
      '31554c0e-ba89-4e09-ac2d-f647d6c61019'
    );
  } finally {
    await mf.dispose();
  }
});
