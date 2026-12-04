import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as postgres from './postgres-control.ts';

const [archive, operatorFile] = process.argv.slice(2);
const operator = (await readFile(operatorFile, 'utf8')).trim();
const quotaFixture = randomUUID();
const url = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev/__preview/credit-authority';
const call = async (method, ...args) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + operator, 'content-type': 'application/json' },
    body: JSON.stringify({ method, args, quotaFixture }),
    signal: AbortSignal.timeout(15_000),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? String(response.status));
  return value;
};

const { startPostgresControl } = postgres.default ?? postgres;
const legacy = await startPostgresControl(archive, true);
const { database } = legacy;
const [owner, removed] = [randomUUID(), randomUUID()];
const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString();
const slotName = 'miu_quota_fixture';
const read = async connection =>
  (
    await connection.query(
      'SELECT user_id AS "userId", window_start, count FROM public.batch_usage ORDER BY user_id'
    )
  ).rows.map(row => ({
    userId: row.userId,
    windowStart: Date.parse(row.window_start),
    count: row.count,
  }));
const apply = batch => call('reconcileLegacyBatchUsage', batch);

try {
  for (const userId of [owner, removed]) {
    await legacy.invoke('seed', { userId, subscription: 0, purchased: 0 });
    await call('importBalances', userId, 0, 0);
    await database.query(
      'INSERT INTO public.batch_usage(user_id,window_start,count) VALUES ($1,$2,3)',
      [userId, hour]
    );
  }
  await database.query('ALTER TABLE public.batch_usage REPLICA IDENTITY FULL');
  const replication = legacy.replicationConnection();
  const reader = await database.connect();
  let cursor;
  try {
    await replication.connect();
    const {
      rows: [slot],
    } = await replication.query(
      `CREATE_REPLICATION_SLOT ${slotName} LOGICAL wal2json (SNAPSHOT 'export')`
    );
    assert.match(slot.snapshot_name, /^[0-9A-F-]+$/i);
    cursor = slot.consistent_point;
    const writer = await database.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('UPDATE public.batch_usage SET count=5 WHERE user_id=$1', [owner]);
      await writer.query('UPDATE public.batch_usage SET count=4 WHERE user_id=$1', [owner]);
      await writer.query('COMMIT');
    } finally {
      writer.release(true);
    }
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await reader.query(`SET TRANSACTION SNAPSHOT '${slot.snapshot_name}'`);
    const changes = await read(reader);
    assert.deepEqual(
      changes.map(row => row.count),
      [3, 3]
    );
    assert.equal(await apply({ previousPosition: '0/0', position: cursor, changes }), 'applied');
    await reader.query('COMMIT');
  } finally {
    reader.release(true);
    await replication.end();
  }

  async function reconcile(removedUser) {
    const { rows } = await database.query(
      `SELECT lsn::text, data::jsonb FROM pg_logical_slot_peek_changes(
        $1, NULL, NULL, 'include-lsn', 'true', 'add-tables', 'public.batch_usage'
      )`,
      [slotName]
    );
    let operations = 0;
    for (const { lsn, data } of rows) {
      assert.equal(lsn, data.nextlsn);
      const finalRows = new Map();
      for (const change of data.change) {
        const deleted = change.kind === 'delete';
        assert.ok(['insert', 'update', 'delete'].includes(change.kind));
        const fields = deleted ? change.oldkeys.keynames : change.columnnames;
        const values = deleted ? change.oldkeys.keyvalues : change.columnvalues;
        const row = {
          userId: values[fields.indexOf('user_id')],
          windowStart: Date.parse(values[fields.indexOf('window_start')]),
          count: deleted ? null : values[fields.indexOf('count')],
        };
        finalRows.set(row.userId + ':' + row.windowStart, row);
      }
      const changes = [...finalRows.values()];
      const batch = { previousPosition: cursor, position: lsn, changes };
      assert.equal(await apply(batch), 'applied');
      assert.equal(await apply(batch), 'replayed');
      await assert.rejects(apply({ ...batch, changes: [] }), /checkpoint/);
      cursor = lsn;
      operations += changes.length;
    }
    for (const row of await read(database)) {
      const quota = await call('checkAndIncrementBatchLimit', row.userId, 1);
      assert.equal(quota.allowed, false);
      assert.equal(quota.current_count, row.count);
    }
    if (removedUser) {
      const resumed = await call('checkAndIncrementBatchLimit', removedUser, 1);
      assert.equal(resumed.allowed, true);
      assert.equal(resumed.current_count, 1);
    }
    const advanced = await database.query(
      'SELECT end_lsn::text FROM pg_replication_slot_advance($1,$2::pg_lsn)',
      [slotName, cursor]
    );
    assert.equal(advanced.rows[0].end_lsn, cursor);
    return operations;
  }

  assert.equal(await reconcile(), 1);
  await database.query('UPDATE public.batch_usage SET count=2 WHERE user_id=$1', [owner]);
  await database.query('DELETE FROM public.batch_usage WHERE user_id=$1', [removed]);
  assert.equal(await reconcile(removed), 2);
  console.log(JSON.stringify({ cycles: 2, operations: 3, cursor, mismatches: 0 }));
} finally {
  await legacy.close();
}
