import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { decodeCreditBalanceTransaction } from '../credit-balance-replication.mjs';
import * as postgres from './postgres-control.ts';

const [schemaArchive, operatorFile] = process.argv.slice(2);
assert(schemaArchive, 'Pass a verified pg_dump archive for a disposable schema-only restore');
const operator = operatorFile && (await readFile(operatorFile, 'utf8')).trim();
const preview =
  'https://miu-supabase-exit-preview.jfurtado141.workers.dev/__preview/credit-balances';
const run = promisify(execFile);
const { startPostgresControl } = postgres.default ?? postgres;
const fixture = await startPostgresControl(schemaArchive, true);
const { database } = fixture;
const [firstUser, removedUser, laterUser] = [randomUUID(), randomUUID(), randomUUID()];
const userIds = [firstUser, removedUser, laterUser];
const slotName = 'miu_balance_fixture';
let runtime;
let d1;
let authority;

async function request(method, batch, userId) {
  const target = operator ? preview : 'http://localhost/credit-balances';
  const url = userId ? target + '?userId=' + userId : target;
  const init = {
    method,
    headers: { authorization: 'Bearer ' + operator, 'content-type': 'application/json' },
    body: batch && JSON.stringify(batch),
    signal: AbortSignal.timeout(15_000),
  };
  const response = await (operator ? fetch(url, init) : runtime.dispatchFetch(url, init));
  const result = await response.json();
  if (!response.ok)
    throw new Error(result.error ?? `Preview balance operation returned ${response.status}`);
  return result.result;
}

async function readProjection(sql) {
  if (!operator) return (await d1.prepare(sql).all()).results;
  const { stdout } = await run(
    fileURLToPath(new URL('../../../node_modules/.bin/wrangler', import.meta.url)),
    [
      'd1',
      'execute',
      'APP_DB',
      '--remote',
      '--config',
      fileURLToPath(new URL('../preview/wrangler.json', import.meta.url)),
      '--command',
      sql,
      '--json',
    ]
  );
  const [result] = JSON.parse(stdout);
  assert.equal(result.success, true);
  return result.results;
}

const apply = batch => request('POST', batch);
const readPools = userId => request('GET', undefined, userId);
const projectionPosition = async () =>
  (
    await readProjection(
      "SELECT position FROM migration_checkpoints WHERE source='public.credit_balances'"
    )
  )[0].position;
const readSource = async connection =>
  (
    await connection.query(
      `SELECT id AS "userId", subscription_credits_balance AS subscription,
    purchased_credits_balance AS purchased FROM public.profiles ORDER BY id`
    )
  ).rows;

try {
  if (!operator) {
    const { outputFiles } = await build({
      stdin: {
        contents: `
          export { CreditAuthority } from '../../../server/cloudflare/credit-authority.mjs';
          import { applyCreditBalanceBatch } from '../credit-balance-replication.mjs';
          export default {
            async fetch(request, env) {
              const authority = env.CREDIT_AUTHORITY.getByName('qualification');
              try {
                const result = request.method === 'GET'
                  ? await authority.readBalancePools(new URL(request.url).searchParams.get('userId'))
                  : await applyCreditBalanceBatch(env.APP_DB, authority, await request.json());
                return Response.json({ result });
              } catch (error) {
                return Response.json({ error: error.message }, { status: 409 });
              }
            },
          };
        `,
        resolveDir: import.meta.dirname,
      },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      external: ['cloudflare:*'],
    });
    runtime = new Miniflare({
      script: outputFiles[0].text,
      modules: true,
      compatibilityDate: '2024-12-30',
      durableObjects: { CREDIT_AUTHORITY: { className: 'CreditAuthority', useSQLite: true } },
      d1Databases: ['APP_DB'],
    });
    const namespace = await runtime.getDurableObjectNamespace('CREDIT_AUTHORITY');
    authority = namespace.getByName('qualification');
    d1 = await runtime.getD1Database('APP_DB');
    for (const file of [
      '0002_migration_checkpoints',
      '0003_credit_projection',
      '0051_legacy_balance_checkpoint',
    ]) {
      const sql = await readFile(
        new URL('../../../d1/migrations/' + file + '.sql', import.meta.url),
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
  await fixture.invoke('seed', { userId: firstUser, subscription: 12, purchased: 4 });
  await fixture.invoke('seed', { userId: removedUser, subscription: 6, purchased: 8 });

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
    await fixture.invoke('seed', { userId: laterUser, subscription: 9, purchased: 3 });
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await reader.query(`SET TRANSACTION SNAPSHOT '${slot.snapshot_name}'`);
    snapshot = await readSource(reader);
    assert.equal(snapshot.length, 2);
    await reader.query('COMMIT');
  } finally {
    reader.release(true);
    await replication.end();
  }

  const initial = { previousPosition: '0/0', position: cursor, changes: snapshot };
  if (!operator) {
    await d1
      .prepare(
        `CREATE TRIGGER fixture_projection_pause BEFORE INSERT ON credit_balance_projection
      BEGIN SELECT RAISE(ABORT, 'fixture projection unavailable'); END`
      )
      .run();
    await assert.rejects(apply(initial), /fixture projection unavailable/);
    assert.equal(await projectionPosition(), '0/0');
    assert.deepEqual(await readPools(firstUser), { subscription: 12, purchased: 4 });
    await d1.prepare('DROP TRIGGER fixture_projection_pause').run();
  }
  assert.equal(await apply(initial), 'applied');
  assert.equal(await apply(initial), 'replayed');

  async function reconcile() {
    const { rows } = await database.query(
      `SELECT lsn::text, data::jsonb FROM pg_logical_slot_peek_changes(
      $1, NULL, NULL, 'include-lsn', 'true', 'add-tables', 'public.profiles'
    )`,
      [slotName]
    );
    const transactions = [];
    for (const { lsn, data } of rows) {
      assert.equal(data.nextlsn, lsn);
      const changes = decodeCreditBalanceTransaction(data);
      const batch = { previousPosition: cursor, position: lsn, changes };
      assert.equal(await apply(batch), 'applied');
      assert.equal(await apply(batch), 'replayed');
      await assert.rejects(apply({ ...batch, changes: [] }), /checkpoint mismatch/);
      assert.equal(await projectionPosition(), lsn);
      const advanced = await database.query(
        'SELECT end_lsn::text FROM pg_replication_slot_advance($1, $2::pg_lsn)',
        [slotName, lsn]
      );
      assert.equal(advanced.rows[0].end_lsn, lsn);
      cursor = lsn;
      transactions.push({ walChanges: data.change.length, accountChanges: changes.length });
    }
    const source = await readSource(database);
    const target = await readProjection(
      `SELECT user_id AS userId, subscription, purchased FROM credit_balance_projection
       WHERE user_id IN ('${userIds.join("','")}') AND seq=0 ORDER BY user_id`
    );
    assert.deepEqual(target, source);
    for (const { userId, ...pools } of source) assert.deepEqual(await readPools(userId), pools);
    return { cursor, transactions, mismatches: 0 };
  }

  const writer = await database.connect();
  try {
    await writer.query("BEGIN; SELECT set_config('app.trusted_credit_operation', 'true', true)");
    await writer.query(
      'UPDATE public.profiles SET subscription_credits_balance=9,purchased_credits_balance=5 WHERE id=$1',
      [firstUser]
    );
    await writer.query('COMMIT');
    const first = await reconcile();
    assert.deepEqual(first.transactions, [
      { walChanges: 1, accountChanges: 1 },
      { walChanges: 1, accountChanges: 1 },
    ]);

    await writer.query("BEGIN; SELECT set_config('app.trusted_credit_operation', 'true', true)");
    await writer.query('DELETE FROM public.profiles WHERE id=$1', [removedUser]);
    await writer.query('UPDATE public.profiles SET subscription_credits_balance=8 WHERE id=$1', [
      laterUser,
    ]);
    await writer.query('UPDATE public.profiles SET purchased_credits_balance=6 WHERE id=$1', [
      laterUser,
    ]);
    await writer.query('COMMIT');
    const second = await reconcile();
    assert.deepEqual(second.transactions, [{ walChanges: 3, accountChanges: 2 }]);
    await assert.rejects(readPools(removedUser), /Credit account not found/);
    if (!operator) {
      await authority.addPurchasedCredits(laterUser, 1, 'pi_test_native_balance_guard');
      await assert.rejects(
        apply({
          previousPosition: cursor,
          position: 'F/FFFFFFEF',
          changes: [{ userId: laterUser, subscription: 1, purchased: 0 }],
        }),
        /Cloudflare already owns/
      );
      assert.deepEqual(await readPools(laterUser), { subscription: 8, purchased: 7 });
      assert.equal(await projectionPosition(), cursor);
    }
    console.log(
      JSON.stringify({
        target: operator ? 'preview' : 'workerd',
        snapshotRows: snapshot.length,
        cycles: [first, second],
      })
    );
  } finally {
    writer.release(true);
  }
} finally {
  try {
    await runtime?.dispose();
  } finally {
    await fixture.close();
  }
}
