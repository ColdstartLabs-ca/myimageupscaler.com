import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { applyAccountBatch } from '../account-snapshot.mjs';
import { applyCreditBalanceBatch } from '../credit-balance-replication.mjs';
import { transactionBatches } from '../replication-checkpoint.mjs';

const { outputFiles } = await build({
  stdin: {
    contents: `export { CreditAuthority } from '../../../server/cloudflare/credit-authority.mjs';
      export default {
        async fetch(request, env) {
          const { method, args } = await request.json();
          try {
            const value = await env.CREDIT_AUTHORITY.getByName(request.headers.get('x-authority'))[method](...args);
            return Response.json(value ?? null);
          } catch (error) {
            return Response.json({ error: error.message }, { status: 409 });
          }
        },
      };`,
    resolveDir: import.meta.dirname,
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'esm',
  external: ['cloudflare:*'],
});

const runtime = new Miniflare({
  modules: true,
  script: outputFiles[0].text,
  compatibilityDate: '2024-12-30',
  d1Databases: ['APP_DB'],
  durableObjects: { CREDIT_AUTHORITY: { className: 'CreditAuthority', useSQLite: true } },
});
const db = await runtime.getD1Database('APP_DB');
for (const migration of [
  '0002_migration_checkpoints',
  '0003_credit_projection',
  '0016_account_replication_checkpoint',
  '0020_cron_job_health',
  '0051_legacy_balance_checkpoint',
]) {
  const sql = await readFile(
    new URL('../../../d1/migrations/' + migration + '.sql', import.meta.url),
    'utf8'
  );
  await db.batch(
    sql
      .split(';')
      .map(statement => statement.trim())
      .filter(Boolean)
      .map(statement => db.prepare(statement))
  );
}
let authorityName = 'durable-object';
async function call(method, ...args) {
  const response = await runtime.dispatchFetch('http://localhost', {
    method: 'POST',
    headers: { 'x-authority': authorityName },
    body: JSON.stringify({ method, args }),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error);
  return value;
}
const authority = { reconcileLegacyBalances: batch => call('reconcileLegacyBalances', batch) };
const checkpoint = source =>
  db
    .prepare('SELECT position FROM migration_checkpoints WHERE source = ?')
    .bind(source)
    .first('position');

// One 200-change transaction at commit position 0/20, then a second one at 0/30.
const balances = Array.from({ length: 200 }, (_, index) => ({
  userId: randomUUID(),
  subscription: index,
  purchased: 2 * index,
}));
const hour = 3_600_000;
const usage = Array.from({ length: 200 }, (_, index) => ({
  userId: balances[index].userId,
  windowStart: hour * (index + 1),
  count: index + 1,
}));
const jobs = Array.from({ length: 200 }, (_, index) => ({
  table: 'cron_job_health',
  kind: 'upsert',
  row: {
    job_key: 'job-' + index,
    last_success_at: '2026-12-04T03:00:00.000000Z',
    counts: { processed: index },
    updated_at: '2026-12-04T03:00:00.000000Z',
  },
}));

test('a 200-change transaction splits into chunks that share one commit position', () => {
  const chunks = transactionBatches('0/10', '0/20', balances);
  assert.deepEqual(
    chunks.map(({ changes, chunk, chunks: total }) => [changes.length, chunk, total]),
    [
      [60, 0, 4],
      [60, 1, 4],
      [60, 2, 4],
      [20, 3, 4],
    ]
  );
  assert.equal(transactionBatches('0/10', '0/20', []).length, 1);
});

test('the Durable Object applies a large transaction in chunks, resumes after a crash and replays exactly', async () => {
  for (const [method, changes] of [
    ['reconcileLegacyBalances', balances],
    ['reconcileLegacyBatchUsage', usage],
  ]) {
    const batches = transactionBatches('0/0', '0/20', changes);
    assert.equal(await call(method, batches[0]), 'applied', method);
    assert.equal(await call(method, batches[1]), 'applied', method);
    // The process dies here. A restart replays the unfinished transaction from its first chunk.
    await assert.rejects(call(method, batches[3]), /checkpoint mismatch/); // out of order
    const resumed = [];
    for (const batch of batches) resumed.push(await call(method, batch));
    assert.deepEqual(resumed, ['replayed', 'replayed', 'applied', 'applied'], method);
    // After the last chunk every chunk of the transaction still replays.
    for (const batch of batches) assert.equal(await call(method, batch), 'replayed', method);
    // A different chunk under the same position and index is rejected, and nothing changes.
    const altered = structuredClone(batches[2]);
    altered.changes[0] = {
      ...altered.changes[0],
      ...(method.endsWith('Usage') ? { count: 9999 } : { subscription: 9999 }),
    };
    await assert.rejects(call(method, altered), /checkpoint mismatch/);
    await assert.rejects(call(method, { ...batches[2], chunks: 5 }), /checkpoint mismatch/);
    // The next transaction starts from the finished position.
    const next = { previousPosition: '0/20', position: '0/30', changes: changes.slice(0, 1) };
    assert.equal(await call(method, next), 'applied', method);
    await assert.rejects(call(method, batches[3]), /checkpoint mismatch/);
  }
  for (const index of [0, 59, 60, 119, 120, 199]) {
    const { userId, subscription, purchased } = balances[index];
    assert.deepEqual(await call('readBalancePools', userId), { subscription, purchased });
  }
  await assert.rejects(
    call('reconcileLegacyBalances', {
      previousPosition: '0/30',
      position: '0/40',
      changes: balances.slice(0, 65),
    }),
    /Invalid replication balance batch/
  );
});

test('D1 applies a large transaction in chunks and keeps the Durable Object and projection in step', async () => {
  authorityName = 'projection';
  const source = 'public.credit_balances';
  const batches = transactionBatches('0/0', '0/20', balances);
  assert.equal(await applyCreditBalanceBatch(db, authority, batches[0]), 'applied');
  assert.equal(await checkpoint(source), '0/0#1');
  // The Durable Object accepted chunk 1, then D1 was unavailable.
  assert.equal(await call('reconcileLegacyBalances', batches[1]), 'applied');
  for (const batch of batches.slice(0, 2))
    assert.equal(
      await applyCreditBalanceBatch(db, authority, batch),
      batch.chunk ? 'applied' : 'replayed'
    );
  assert.equal(await checkpoint(source), '0/0#2');
  for (const batch of batches.slice(2))
    assert.equal(await applyCreditBalanceBatch(db, authority, batch), 'applied');
  assert.equal(await checkpoint(source), '0/20');
  for (const batch of batches)
    assert.equal(await applyCreditBalanceBatch(db, authority, batch), 'replayed');
  assert.equal(
    await db.prepare('SELECT count(*) AS n FROM credit_balance_projection').first('n'),
    200
  );
  await assert.rejects(
    applyCreditBalanceBatch(db, authority, { ...batches[1], changes: balances.slice(0, 1) }),
    /mismatch/i
  );
});

test('the account state checkpoint chunks a 200-row transaction and rejects a different chunk', async () => {
  const source = 'public.account_state';
  const batches = transactionBatches('0/0', '0/40', jobs);
  assert.equal(await applyAccountBatch(db, batches[0]), 'applied');
  assert.equal(await applyAccountBatch(db, batches[1]), 'applied');
  assert.equal(await checkpoint(source), '0/0#2');
  assert.equal(await db.prepare('SELECT count(*) AS n FROM cron_job_health').first('n'), 120);
  await assert.rejects(applyAccountBatch(db, batches[3]), /checkpoint mismatch/);
  assert.deepEqual(await Promise.all(batches.map(batch => applyAccountBatch(db, batch))), [
    'replayed',
    'replayed',
    'applied',
    'applied',
  ]);
  assert.equal(await checkpoint(source), '0/40');
  assert.equal(await db.prepare('SELECT count(*) AS n FROM cron_job_health').first('n'), 200);
  for (const batch of batches) assert.equal(await applyAccountBatch(db, batch), 'replayed');
  const altered = structuredClone(batches[2]);
  altered.changes[0].row.counts = { processed: -1 };
  await assert.rejects(applyAccountBatch(db, altered), /checkpoint mismatch/);
  assert.equal(
    await db
      .prepare(
        "SELECT json_extract(counts, '$.processed') AS n FROM cron_job_health WHERE job_key='job-120'"
      )
      .first('n'),
    120
  );
  const next = { previousPosition: '0/40', position: '0/50', changes: jobs.slice(0, 1) };
  assert.equal(await applyAccountBatch(db, next), 'applied');
  await assert.rejects(applyAccountBatch(db, batches[3]), /checkpoint mismatch/);
});

test.after(() => runtime.dispose());
