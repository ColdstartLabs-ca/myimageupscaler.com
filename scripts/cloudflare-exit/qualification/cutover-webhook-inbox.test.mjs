import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { CutoverWebhookInbox } from '../../../server/cloudflare/cutover-webhook-inbox.mjs';

test('the inbox keeps the first durable receipt and replays a stale lease with the same event ID', async () => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['CUTOVER_INBOX'],
  });
  try {
    const db = await mf.getD1Database('CUTOVER_INBOX');
    const migration = await readFile(
      new URL('../../../d1/inbox-migrations/0001_cutover_webhook_inbox.sql', import.meta.url),
      'utf8'
    );
    await db.batch(
      migration
        .split(';')
        .map(sql => sql.trim())
        .filter(Boolean)
        .map(sql => db.prepare(sql))
    );
    const inbox = new CutoverWebhookInbox(db);
    const event = { id: 'evt_inbox', type: 'invoice.paid', data: { amount: 1000 } };
    await inbox.enqueue(event, 2);
    await Promise.all(
      Array.from({ length: 8 }, () => inbox.enqueue({ ...event, data: { amount: 0 } }, 3))
    );

    const attempts = await Promise.all(Array.from({ length: 8 }, () => inbox.claim(1000)));
    const leases = attempts.filter(Boolean);
    assert.equal(leases.length, 1);
    const original = leases[0];
    assert.deepEqual(original.event, event);
    assert.equal(original.receivedEpoch, 2);
    assert.equal(await inbox.claim(1100), null);

    const replay = await inbox.claim(original.expiresAt);
    assert.deepEqual(replay.event, event);
    assert.notEqual(replay.leaseId, original.leaseId);
    assert.equal(await inbox.acknowledge(event.id, original.leaseId, 'legacy receipt 1'), false);
    await assert.rejects(inbox.acknowledge(event.id, replay.leaseId, ''), /proof/);
    assert.equal(await inbox.acknowledge(event.id, replay.leaseId, 'new receipt 2'), true);
    assert.equal(await inbox.acknowledge(event.id, replay.leaseId, 'new receipt 2'), true);
    await inbox.enqueue(event, 4);
    assert.equal(await inbox.claim(replay.expiresAt), null);

    const row = await db.prepare('SELECT epoch, delivery_proof FROM cutover_webhook_inbox').first();
    assert.deepEqual(row, { epoch: 2, delivery_proof: 'new receipt 2' });

    const nextEvent = { id: 'evt_after_interrupted_delivery', type: 'invoice.paid' };
    await inbox.enqueue(nextEvent, 3);
    const destination = new Map();
    const deliverWithLostResponse = async received => {
      destination.set(received.id, received);
      throw new Error('Destination committed before the response was lost');
    };
    await assert.rejects(
      inbox.replayOne(deliverWithLostResponse, { now: 200_000, eventId: nextEvent.id }),
      /response was lost/
    );
    assert.equal(await inbox.replayOne(deliverWithLostResponse, { now: 200_001 }), null);

    const replayed = await inbox.replayOne(
      async received => {
        assert.deepEqual(destination.get(received.id), received);
        return 'verified destination receipt: ' + received.id;
      },
      { now: 260_000 }
    );
    assert.deepEqual(replayed, { eventId: nextEvent.id, receivedEpoch: 3 });
    assert.equal(destination.size, 1);
    const acknowledged = await db
      .prepare('SELECT delivery_proof FROM cutover_webhook_inbox WHERE event_id = ?')
      .bind(nextEvent.id)
      .first();
    assert.equal(acknowledged.delivery_proof, 'verified destination receipt: ' + nextEvent.id);
  } finally {
    await mf.dispose();
  }
});
