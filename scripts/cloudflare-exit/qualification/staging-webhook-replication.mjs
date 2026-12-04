import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import {
  applyWebhookReceiptBatch,
  decodeWebhookReceiptTransaction,
  normalizeWebhookReceipt,
} from '../webhook-replication.mjs';
import { startPostgresControl } from './postgres-control.ts';

const [schemaArchive] = process.argv.slice(2);
assert(schemaArchive, 'Pass a verified pg_dump archive for a disposable schema-only restore');
const fixture = await startPostgresControl(schemaArchive, true);
const { database } = fixture;
let mf;
try {
  mf = new Miniflare({ modules: true, script: 'export default {}', d1Databases: ['APP_DB'] });
  const d1 = await mf.getD1Database('APP_DB');
  for (const file of ['0001_webhook_events', '0002_migration_checkpoints']) {
    const migration = await readFile(
      new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
      'utf8'
    );
    await d1.batch(
      migration
        .split(';')
        .map(sql => sql.trim())
        .filter(Boolean)
        .map(sql => d1.prepare(sql))
    );
  }

  const { rows } = await database.query('SELECT count(*)::int AS count FROM public.webhook_events');
  assert.equal(rows[0].count, 0, 'The schema-only restore must have no source receipts');
  await database.query(`
    INSERT INTO public.webhook_events (event_id, event_type, payload)
    VALUES ('evt_snapshot_a', 'invoice.paid', '{"seed":1}'),
           ('evt_snapshot_b', 'invoice.paid', '{"seed":2}')
  `);

  // This disposable source is idle between slot creation and the snapshot.
  const slot = await database.query(
    "SELECT lsn::text FROM pg_create_logical_replication_slot('miu_receipt_fixture', 'wal2json')"
  );
  let cursor = slot.rows[0].lsn;
  const readSource = async () => {
    const result = await database.query(
      'SELECT to_jsonb(w) AS receipt FROM public.webhook_events w ORDER BY event_id'
    );
    return result.rows.map(({ receipt }) => normalizeWebhookReceipt(receipt));
  };
  const snapshot = await readSource();
  await applyWebhookReceiptBatch(d1, {
    previousPosition: '0/0',
    position: cursor,
    changes: snapshot.map(row => ({ kind: 'upsert', row })),
  });

  async function reconcile() {
    const result = await database.query(`
      SELECT lsn::text, data::jsonb FROM pg_logical_slot_peek_changes(
        'miu_receipt_fixture', NULL, NULL, 'include-lsn', 'true', 'add-tables', 'public.webhook_events'
      )
    `);
    const operations = [];
    let omittedUnchangedPayload = false;
    for (const { lsn, data } of result.rows) {
      assert.equal(lsn, data.nextlsn);
      const changes = decodeWebhookReceiptTransaction(data);
      operations.push(...changes.map(change => change.kind));
      omittedUnchangedPayload ||= changes.some(
        change => change.kind === 'patch' && !Object.hasOwn(change.row, 'payload')
      );
      const batch = { previousPosition: cursor, position: lsn, changes };
      assert.equal(await applyWebhookReceiptBatch(d1, batch), 'applied');
      assert.equal(await applyWebhookReceiptBatch(d1, batch), 'replayed');
      const advanced = await database.query(
        "SELECT end_lsn::text FROM pg_replication_slot_advance('miu_receipt_fixture', $1::pg_lsn)",
        [lsn]
      );
      assert.equal(advanced.rows[0].end_lsn, lsn);
      cursor = lsn;
    }
    const receipts = await readSource();
    const actual = await d1.prepare('SELECT * FROM webhook_events ORDER BY event_id').all();
    assert.deepEqual(
      actual.results.map(row => ({
        ...row,
        payload: row.payload === null ? null : JSON.parse(row.payload),
        recoverable: row.recoverable === null ? null : Boolean(row.recoverable),
      })),
      receipts
    );
    return { cursor, operations, rows: receipts.length, mismatches: 0, omittedUnchangedPayload };
  }

  const client = await database.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      UPDATE public.webhook_events SET status = 'completed', payload = NULL WHERE event_id = 'evt_snapshot_a';
      DELETE FROM public.webhook_events WHERE event_id = 'evt_snapshot_b';
    `);
    await client.query(
      "INSERT INTO public.webhook_events (event_id, event_type, payload) VALUES ('evt_snapshot_c', 'invoice.paid', $1)",
      [{ sample: randomBytes(12_000).toString('hex') }]
    );
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  const first = await reconcile();
  assert.deepEqual(first.operations, ['patch', 'delete', 'upsert']);

  await database.query(`
    BEGIN;
    UPDATE public.webhook_events SET status = 'failed', retry_count = 1 WHERE event_id = 'evt_snapshot_c';
    DELETE FROM public.webhook_events WHERE event_id = 'evt_snapshot_a';
    INSERT INTO public.webhook_events (event_id, event_type, payload)
    VALUES ('evt_snapshot_d', 'invoice.payment_failed', '{"retry":true}');
    COMMIT;
  `);
  const second = await reconcile();
  assert.deepEqual(second.operations, ['patch', 'delete', 'upsert']);
  assert.equal(second.omittedUnchangedPayload, true);
  console.log(JSON.stringify({ snapshotRows: snapshot.length, cycles: [first, second] }, null, 2));
} finally {
  try {
    await mf?.dispose();
  } finally {
    await fixture.close();
  }
}
