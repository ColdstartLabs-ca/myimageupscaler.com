import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Miniflare } from 'miniflare';
import {
  applyFinanceBatch,
  decodeAccountTransaction,
  readAccountSnapshotPage,
} from '../account-snapshot.mjs';
import { startPostgresControl } from './postgres-control.ts';

const [schemaArchive, previewOperatorFile] = process.argv.slice(2);
const previewOperator = previewOperatorFile && (await readFile(previewOperatorFile, 'utf8')).trim();
const preview = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const wrangler = fileURLToPath(new URL('../../../node_modules/.bin/wrangler', import.meta.url));
const previewConfig = fileURLToPath(new URL('../preview/wrangler.json', import.meta.url));
const runFile = promisify(execFile);
assert(schemaArchive, 'Pass a verified pg_dump archive for a disposable schema-only restore');
const fixture = await startPostgresControl(schemaArchive, true);
const { database } = fixture;
const slotName = 'miu_finance_fixture';
const tables = ['credit_transactions', 'processing_credit_reservations'];
const userId = randomUUID();
const usageId = randomUUID();
const jobId = randomUUID();
const unrelatedId = randomUUID();
const grantId = randomUUID();
const refundId = randomUUID();
const at = '2026-12-04T08:00:00.123456Z';
const longDescription = randomBytes(12_000).toString('hex');
let runtime;
try {
  let d1;
  if (!previewOperator) {
    runtime = new Miniflare({
      modules: true,
      script: 'export default {}',
      d1Databases: ['APP_DB'],
    });
    d1 = await runtime.getD1Database('APP_DB');
    for (const migration of [
      '0002_migration_checkpoints',
      '0003_credit_projection',
      '0004_processing_credit_reservations',
      '0006_async_reservation_context',
      '0007_async_prediction_id',
      '0008_async_observation_state',
      '0009_async_delivery_completion',
      '0010_async_recovery_discovery',
      '0011_async_observation_lease',
      '0035_async_hard_worker_observation',
      '0050_credit_replication_checkpoint',
    ]) {
      const sql = await readFile(
        new URL('../../../d1/migrations/' + migration + '.sql', import.meta.url),
        'utf8'
      );
      await d1.batch(
        sql
          .split(';')
          .map(statement => statement.trim())
          .filter(Boolean)
          .map(statement => d1.prepare(statement))
      );
    }
  }
  async function apply(batch) {
    if (!previewOperator) return applyFinanceBatch(d1, batch);
    const response = await fetch(preview + '/__preview/credit-deltas', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + previewOperator,
        'content-type': 'application/json',
      },
      body: JSON.stringify(batch),
      signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? `Preview delta returned ${response.status}`);
    return result.result;
  }

  async function readTarget(sql) {
    if (!previewOperator) return (await d1.prepare(sql).all()).results;
    const { stdout } = await runFile(wrangler, [
      'd1',
      'execute',
      'APP_DB',
      '--remote',
      '--config',
      previewConfig,
      '--command',
      sql,
      '--json',
    ]);
    const [result] = JSON.parse(stdout);
    assert.equal(result.success, true);
    return result.results;
  }

  assert.equal(
    (await fixture.invoke('seed', { userId, subscription: 11, purchased: 7 })).outcome,
    'imported'
  );
  const createLedger = (connection, id, amount, type, description) =>
    connection.query(
      `INSERT INTO public.credit_transactions (id,user_id,amount,type,reference_id,description,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, userId, amount, type, 'preview-' + id, description, at]
    );
  await createLedger(database, usageId, -3, 'usage', longDescription);
  await createLedger(database, unrelatedId, 2, 'bonus', 'temporary bonus');
  await database.query(
    `INSERT INTO public.processing_credit_reservations
      (job_id,user_id,usage_transaction_id,amount,consumed_subscription,consumed_purchased,created_at,updated_at)
     VALUES ($1,$2,$3,3,2,1,$4,$4)`,
    [jobId, userId, usageId, at]
  );

  let cursor;
  let snapshot;
  const replication = fixture.replicationConnection();
  const reader = await database.connect();
  try {
    await replication.connect();
    const {
      rows: [slot],
    } = await replication.query(
      `CREATE_REPLICATION_SLOT ${slotName} LOGICAL wal2json (SNAPSHOT 'export')`
    );
    assert.match(slot.snapshot_name, /^[0-9A-F-]+$/i);
    cursor = slot.consistent_point;
    await createLedger(database, grantId, 5, 'purchase', 'committed after snapshot export');
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await reader.query(`SET TRANSACTION SNAPSHOT '${slot.snapshot_name}'`);
    snapshot = (
      await Promise.all(
        tables.map(async table =>
          (await readAccountSnapshotPage(reader, table)).map(row => ({
            table,
            kind: 'upsert',
            row,
          }))
        )
      )
    ).flat();
    assert.equal(snapshot.length, 3);
    await reader.query('COMMIT');
  } finally {
    reader.release(true);
    await replication.end();
  }

  const initial = { previousPosition: '0/0', position: cursor, changes: snapshot };
  assert.equal(await apply(initial), 'applied');
  assert.equal(await apply(initial), 'replayed');

  async function reconcile() {
    const { rows } = await database.query(
      `SELECT lsn::text, data::jsonb FROM pg_logical_slot_peek_changes(
        $1, NULL, NULL, 'include-lsn', 'true', 'add-tables', $2
      )`,
      [slotName, tables.map(table => 'public.' + table).join(',')]
    );
    const operations = [];
    let keptDescription = false;
    for (const { lsn, data } of rows) {
      assert.equal(data.nextlsn, lsn);
      const changes = decodeAccountTransaction(data);
      operations.push(...changes.map(change => [change.table, change.kind]));
      keptDescription ||= changes.some(
        change =>
          change.kind === 'patch' &&
          change.row.id === usageId &&
          !Object.hasOwn(change.row, 'description')
      );
      const batch = { previousPosition: cursor, position: lsn, changes };
      assert.equal(await apply(batch), 'applied');
      assert.equal(await apply(batch), 'replayed');
      await assert.rejects(apply({ ...batch, changes: [] }), /checkpoint mismatch/);
      const [{ position: targetPosition }] = await readTarget(
        "SELECT position FROM migration_checkpoints WHERE source='public.credit_state'"
      );
      assert.equal(targetPosition, lsn);
      const advanced = await database.query(
        'SELECT end_lsn::text FROM pg_replication_slot_advance($1, $2::pg_lsn)',
        [slotName, lsn]
      );
      assert.equal(advanced.rows[0].end_lsn, targetPosition);
      cursor = lsn;
    }

    for (const table of tables) {
      const column = table === 'credit_transactions' ? 'id' : 'job_id';
      // The replica has a destination-only observation version and JSON as text.
      const source = await readAccountSnapshotPage(database, table);
      const result = await readTarget(
        `SELECT * FROM ${table} WHERE user_id='${userId}' ORDER BY ${column}`
      );
      const canonical = row =>
        Object.fromEntries(
          Object.entries(row)
            .filter(([name]) => name !== 'observation_version')
            .map(([name, value]) => {
              if (['attempt_history', 'result_context'].includes(name) && typeof value === 'string')
                return [name, JSON.parse(value)];
              if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value))
                return [
                  name,
                  value.replace(
                    /(?:\.([0-9]{1,6}))?(?:Z|\+00:00)$/,
                    (_, fraction = '') => '.' + fraction.padEnd(6, '0') + 'Z'
                  ),
                ];
              return [name, value];
            })
        );
      assert.deepEqual(result.map(canonical), source.map(canonical));
    }
    return { cursor, operations, keptDescription, mismatches: 0 };
  }

  const write = await database.connect();
  try {
    await write.query('BEGIN');
    await write.query('UPDATE public.credit_transactions SET reference_id=$2 WHERE id=$1', [
      usageId,
      'preview-usage-changed',
    ]);
    await write.query('DELETE FROM public.credit_transactions WHERE id=$1', [unrelatedId]);
    await write.query(
      `UPDATE public.processing_credit_reservations SET status='completed', completed_at=$2, updated_at=$2 WHERE job_id=$1`,
      [jobId, at]
    );
    await write.query('COMMIT');
    const first = await reconcile();
    assert.equal(first.keptDescription, true);
    assert.deepEqual(
      first.operations.map(([, kind]) => kind),
      ['upsert', 'patch', 'delete', 'patch']
    );

    await write.query('BEGIN');
    await createLedger(write, refundId, 3, 'refund', 'synthetic refund');
    await write.query(
      `UPDATE public.processing_credit_reservations
       SET status='refunded', refund_transaction_id=$2, refunded_at=$3, updated_at=$3 WHERE job_id=$1`,
      [jobId, refundId, at]
    );
    await write.query('COMMIT');
    const second = await reconcile();
    assert.deepEqual(
      second.operations.map(([, kind]) => kind),
      ['upsert', 'patch']
    );
    console.log(
      JSON.stringify({
        target: previewOperator ? 'preview' : 'workerd',
        snapshotRows: snapshot.length,
        cycles: [first, second],
      })
    );
  } finally {
    write.release(true);
  }
} finally {
  try {
    await runtime?.dispose();
  } finally {
    await fixture.close();
  }
}
