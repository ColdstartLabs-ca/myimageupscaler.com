import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { applyWebhookReceiptBatch } from '../webhook-replication.mjs';

const first = '650aab3a-a0ba-422d-8aff-c3849bdf72b9';
const second = 'd47188b8-e943-4c4c-bb90-d756e75905ae';
const third = 'cab78285-c59e-49bb-9742-920bd6fdfeaa';
const fourth = 'ee253ae4-db1b-48b7-b42a-13b2442b78ce';

function receipt(id, eventId, status = 'processing') {
  return {
    id,
    event_id: eventId,
    event_type: 'invoice.paid',
    processed_at: '2026-12-04T04:00:00.000Z',
    status,
    created_at: '2026-12-04T04:00:00.000Z',
    updated_at: '2026-12-04T04:02:00.000Z',
    payload: status === 'completed' ? null : { id: eventId },
    error_message: null,
    completed_at: status === 'completed' ? '2026-12-04T04:02:00.000Z' : null,
    retry_count: null,
    last_retry_at: null,
    recoverable: true,
  };
}

test('snapshot and two receipt delta cycles advance atomically and preserve source IDs', async () => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await mf.getD1Database('APP_DB');
    for (const name of ['0001_webhook_events', '0002_migration_checkpoints']) {
      const migration = await readFile(
        new URL(`../../../d1/migrations/${name}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        migration
          .split(';')
          .map(sql => sql.trim())
          .filter(Boolean)
          .map(sql => db.prepare(sql))
      );
    }
    const upsert = row => ({ kind: 'upsert', row });
    const deleted = id => ({ kind: 'delete', id });
    const apply = (previousPosition, position, changes) =>
      applyWebhookReceiptBatch(db, { previousPosition, position, changes });

    const a = receipt(first, 'evt_a');
    const b = receipt(second, 'evt_b');
    const c = receipt(third, 'evt_c');
    const d = receipt(fourth, 'evt_d');
    const completedA = receipt(first, 'evt_a', 'completed');
    await apply('0/0', '0/FF', [upsert(a), upsert(b)]);
    const delta = [upsert(completedA), deleted(second), upsert(c)];
    const attempts = await Promise.all(
      Array.from({ length: 8 }, () => apply('0/FF', '0/100', delta))
    );
    assert.equal(attempts.filter(outcome => outcome === 'applied').length, 1);
    assert.equal(attempts.filter(outcome => outcome === 'replayed').length, 7);
    await assert.rejects(apply('0/FF', '0/100', [deleted(first)]), /checkpoint/);
    await assert.rejects(apply('0/FF', '0/105', [deleted(first)]), /checkpoint/);
    await assert.rejects(
      apply('0/100', '0/105', [deleted(first), upsert({ ...d, status: 'invalid' })]),
      /constraint/i
    );

    assert.equal(await apply('0/100', '1/0', [deleted(third), upsert(d)]), 'applied');
    const actual = await db.prepare('SELECT * FROM webhook_events ORDER BY event_id').all();
    assert.deepEqual(
      actual.results,
      [completedA, d].map(row => ({
        ...row,
        payload: row.payload && JSON.stringify(row.payload),
        recoverable: 1,
      }))
    );
  } finally {
    await mf.dispose();
  }
});
