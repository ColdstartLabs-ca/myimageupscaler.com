// Proves that a real production backup survives the cutover import with every customer's credits,
// subscriptions and payment history intact. Everything stays on this machine: the backup restores
// into a network-isolated PostgreSQL container, and D1 and the CreditAuthority run in-memory.
// It prints only aggregate counts, never customer rows.
// Usage: node paying-user-preservation.mjs <verified pg_dump .dump.gz>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { applyAccountBatch, applyFinanceBatch, readAccountSnapshot } from '../account-snapshot.mjs';
import { applyCreditBalanceBatch } from '../credit-balance-replication.mjs';
import { snapshotBatches } from '../replication-checkpoint.mjs';
import * as postgres from './postgres-control.ts';

const started = Date.now();
const [dump] = process.argv.slice(2);
assert(dump, 'Pass a verified pg_dump archive');
const { startPostgresControl } = postgres.default ?? postgres;
const fixture = await startPostgresControl(dump);
const { database, container } = fixture;
const keys = {
  profiles: 'id',
  subscriptions: 'id',
  dispute_events: 'id',
  auto_top_up_settings: 'user_id',
  saved_images: 'id',
  credit_transactions: 'id',
  processing_credit_reservations: 'job_id',
};

let runtime;
try {
  // 1. Source: the customer tables of the backup, loaded without triggers or foreign keys.
  execFileSync(
    'sh',
    [
      '-c',
      `gzip -dc "$1" | docker exec -i "$2" pg_restore --data-only --schema=public --disable-triggers \
        --no-owner --exit-on-error --username=supabase_admin --dbname=postgres \
        ${Object.keys(keys)
          .map(table => '--table=' + table)
          .join(' ')}`,
      'restore',
      dump,
      container,
    ],
    { stdio: ['ignore', 'ignore', 'inherit'], timeout: 600_000 }
  );

  // 2. Destination: one D1 with every migration and one CreditAuthority.
  const { outputFiles } = await build({
    stdin: {
      contents: `export { CreditAuthority } from '../../../server/cloudflare/credit-authority.mjs';
        export default { fetch: () => new Response(null, { status: 404 }) };`,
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
  const d1 = await runtime.getD1Database('APP_DB');
  const authority = (await runtime.getDurableObjectNamespace('CREDIT_AUTHORITY')).getByName(
    'production-rehearsal'
  );
  const migrationDir = new URL('../../../d1/migrations/', import.meta.url);
  for (const file of (await readdir(migrationDir)).filter(name => name.endsWith('.sql')).sort()) {
    // Drop comments outside string literals, then split on semicolons but keep each
    // CREATE TRIGGER ... END; body whole.
    const sql = (await readFile(new URL(file, migrationDir), 'utf8')).replace(
      /('(?:[^']|'')*')|--.*$/gm,
      (match, literal) => literal ?? ''
    );
    const statements = [];
    let pending = '';
    for (const part of sql.split(';')) {
      pending += part + ';';
      if (/\bCREATE\s+TRIGGER\b/i.test(pending) && !/\bEND\s*;$/i.test(pending.trim())) continue;
      if (pending.replace(/;/g, '').trim()) statements.push(pending.trim());
      pending = '';
    }
    const prepared = statements.map(value => d1.prepare(value));
    if (prepared.length) await d1.batch(prepared);
  }

  // 3. One consistent read of the source, as the cutover's exported slot snapshot gives.
  const reader = await database.connect();
  const source = {};
  let consistentPoint;
  try {
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    consistentPoint = (await reader.query('SELECT pg_current_wal_lsn()::text AS lsn')).rows[0].lsn;
    for (const table of Object.keys(keys)) source[table] = await readAccountSnapshot(reader, table);
    source.balances = (
      await reader.query(`SELECT id AS "userId", subscription_credits_balance AS subscription,
        purchased_credits_balance AS purchased FROM public.profiles ORDER BY id`)
    ).rows;
    await reader.query('COMMIT');
  } finally {
    reader.release();
  }

  // 4. The cutover import: each replication source loads its snapshot in chained pages.
  const upserts = tables =>
    tables.flatMap(table => source[table].map(row => ({ table, kind: 'upsert', row })));
  const load = async (changes, apply) => {
    for (const batch of snapshotBatches(changes, consistentPoint)) {
      assert.equal(await apply(batch), 'applied');
      assert.equal(await apply(batch), 'replayed');
    }
  };
  await load(
    upserts([
      'profiles',
      'subscriptions',
      'dispute_events',
      'auto_top_up_settings',
      'saved_images',
    ]),
    batch => applyAccountBatch(d1, batch)
  );
  await load(source.balances, batch => applyCreditBalanceBatch(d1, authority, batch));
  await load(upserts(['credit_transactions', 'processing_credit_reservations']), batch =>
    applyFinanceBatch(d1, batch, authority)
  );
  const { results: checkpoints } = await d1
    .prepare(
      `SELECT source, position FROM migration_checkpoints WHERE source IN
       ('public.account_state','public.credit_balances','public.credit_state')`
    )
    .all();
  assert.equal(checkpoints.length, 3);
  for (const checkpoint of checkpoints)
    assert.equal(checkpoint.position, consistentPoint.toUpperCase());

  // 5. Reconcile, independently of the importers.
  const counts = {};
  for (const table of Object.keys(keys)) {
    counts[table] = await d1.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first('n');
    assert.equal(counts[table], source[table].length, table + ' row count');
  }
  const time = value => (value === null ? null : Date.parse(value));
  const same = async (table, columns, times = []) => {
    const key = keys[table];
    const { results } = await d1
      .prepare(`SELECT ${[...columns, ...times].join(', ')} FROM ${table} ORDER BY ${key}`)
      .all();
    const ordered = [...source[table]].sort((a, b) =>
      a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0
    );
    let mismatches = 0;
    ordered.forEach((row, index) => {
      const copy = results[index];
      const ok =
        columns.every(column => {
          const value = row[column];
          return typeof value === 'boolean'
            ? copy[column] === Number(value)
            : copy[column] === value;
        }) && times.every(column => time(copy[column]) === time(row[column]));
      if (!ok) mismatches++;
    });
    assert.equal(mismatches, 0, table + ' field mismatches');
  };
  await same(
    'profiles',
    ['id', 'stripe_customer_id', 'subscription_status', 'subscription_tier'],
    ['created_at']
  );
  await same(
    'subscriptions',
    ['id', 'user_id', 'status', 'price_id', 'cancel_at_period_end', 'scheduled_price_id'],
    ['current_period_start', 'current_period_end', 'canceled_at']
  );
  await same(
    'credit_transactions',
    ['id', 'user_id', 'amount', 'type', 'reference_id'],
    ['created_at']
  );
  await same(
    'dispute_events',
    ['id', 'dispute_id', 'user_id', 'charge_id', 'amount_cents', 'credits_held', 'status'],
    ['created_at', 'evidence_due_at']
  );
  await same('auto_top_up_settings', ['user_id', 'enabled']);
  await same('saved_images', ['id', 'user_id']);
  await same('processing_credit_reservations', ['job_id', 'user_id', 'status']);

  const balanceMismatches = async () => {
    let bad = 0;
    for (const { userId, subscription, purchased } of source.balances) {
      const pools = await authority.readBalancePools(userId);
      if (pools.subscription !== subscription || pools.purchased !== purchased) bad++;
    }
    const { results } = await d1
      .prepare(
        'SELECT user_id, subscription, purchased FROM credit_balance_projection ORDER BY user_id'
      )
      .all();
    const projected = new Map(results.map(row => [row.user_id, row]));
    for (const { userId, subscription, purchased } of source.balances) {
      const row = projected.get(userId);
      if (row?.subscription !== subscription || row?.purchased !== purchased) bad++;
    }
    return bad;
  };
  assert.equal(await balanceMismatches(), 0, 'balance mismatches before Stripe replay');

  // 6. Every historical Stripe grant, replayed after cutover, adds zero credits.
  const grants = source.credit_transactions.filter(
    row => row.amount > 0 && row.reference_id && ['purchase', 'subscription'].includes(row.type)
  );
  for (const row of grants) {
    if (row.type === 'purchase')
      await authority.addPurchasedCredits(
        row.user_id,
        row.amount,
        row.reference_id,
        'replay check'
      );
    else
      await authority.addSubscriptionCredits(
        row.user_id,
        row.amount,
        row.reference_id,
        'replay check'
      );
  }
  assert.equal(await balanceMismatches(), 0, 'balance mismatches after Stripe replay');

  const sum = (rows, field) => rows.reduce((total, row) => total + row[field], 0);
  const payers = new Set([
    ...source.subscriptions.map(row => row.user_id),
    ...grants.map(row => row.user_id),
    ...source.profiles.filter(row => row.stripe_customer_id).map(row => row.id),
  ]);
  console.log(
    JSON.stringify(
      {
        outcome: 'preserved',
        consistentPoint,
        rows: counts,
        accounts: source.balances.length,
        payingAccounts: payers.size,
        activeSubscriptions: source.subscriptions.filter(row => row.status === 'active').length,
        subscriptionCredits: sum(source.balances, 'subscription'),
        purchasedCredits: sum(source.balances, 'purchased'),
        stripeGrantsReplayed: grants.length,
        balanceMismatches: 0,
        fieldMismatches: 0,
        seconds: Math.round((Date.now() - started) / 1000),
      },
      null,
      2
    )
  );
} finally {
  await runtime?.dispose();
  await fixture.close();
}
