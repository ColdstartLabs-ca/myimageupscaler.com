#!/usr/bin/env node
// Production handoff driver: moves production Supabase PostgreSQL into the Cloudflare Worker through
// the operator import endpoint (server/cloudflare/cutover-import.mjs). It is the production form of the
// staging rehearsal (qualification/staging-handoff.mjs): ONE wal2json slot, ONE exported snapshot for
// every source, chunked batches, checkpoint resume, and a slot that advances only after every source
// finished a transaction. It prints aggregates only, never customer rows, connection strings or tokens.
//
//   export MIU_PG_URL='postgresql://postgres:<password>@db.<ref>.supabase.co:5432/postgres?sslmode=no-verify'
//   node production-handoff.mjs slot      --pg MIU_PG_URL                      # keep running during the snapshot
//   node production-handoff.mjs snapshot  --pg MIU_PG_URL --origin https://myimageupscaler.com \
//        --token-file ~/.miu-operator-token --snapshot-name <name> --consistent-point <lsn>
//   node production-handoff.mjs drain     --pg MIU_PG_URL --origin ... --token-file ... \
//        --consistent-point <lsn> [--until-lsn <fence lsn>]
//   node production-handoff.mjs reconcile --pg MIU_PG_URL --origin ... --token-file ... [--until-lsn <lsn>]   # destination = wrangler d1 --remote (run with CLOUDFLARE_API_TOKEN unset)
//   node production-handoff.mjs adopt-jobs --pg MIU_PG_URL --origin ... --token-file ...   # after the final drain
//   node production-handoff.mjs verify-paying --pg MIU_PG_URL [--skip-r2] [--r2-endpoint <url>]   # every paying account, source vs D1 (wrangler --remote) and R2 HEAD
//        (R2 HEAD needs R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and CLOUDFLARE_ACCOUNT_ID in the environment; exit 0 clean, 1 mismatch, missing object or error)
//   node production-handoff.mjs final --pg MIU_PG_URL --origin ... --token-file ... --consistent-point <lsn> [--until-lsn <fence lsn>] [--skip-r2]
//        # after the write fence is held: auth refresh (new signups, changed users, hard deletes), then the
//        # fence LSN is read (after the refresh, so the drain covers whatever the refresh missed), drain to it,
//        # adopt-jobs, reconcile, verify-paying. Stops at the first failure; exit 0 only if every step is clean.
//        # Rerunnable: run it again after the cutover version deploys and before recover-forward to catch the
//        # last few seconds. Residual risk: a browser that refreshes its Supabase token or signs up after the
//        # final run, before recover-forward, is not carried over (the Supabase-era session then signs in again).
//   node production-handoff.mjs drop-slot --pg MIU_PG_URL --yes                # explicit only
//
// PostgreSQL URL: logical replication needs a DIRECT connection (db.<ref>.supabase.co:5432, or the session
// pooler on 5432). The transaction pooler (6543) cannot open a replication connection or pin a snapshot.
// The role needs REPLICATION (role `postgres` has it). `--pg` names the environment variable, never the URL.
//
// The exported snapshot lives only while the `slot` process keeps its replication connection open. Leave it
// running until `snapshot` reports every source complete. A killed `snapshot` resumes from the stored
// checkpoints with the same --snapshot-name. If `slot` itself dies first, the slot has to be dropped, the
// destination reset, and the run restarted, because a new snapshot has a new consistent point.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { AwsClient } from 'aws4fetch';
import pg from 'pg';
import { readInFlightAsyncJobs } from './async-job-adoption.mjs';
import {
  accountSnapshotKey,
  decodeAccountTransaction,
  readAccountSnapshotPage,
} from './account-snapshot.mjs';
import {
  countSourceRefreshTokens,
  readAuthSnapshotPage,
  readRefreshTokenSnapshotPage,
} from './auth-snapshot.mjs';
import { decodeCreditBalanceTransaction } from './credit-balance-replication.mjs';
import { normalizeGalleryAuthActivity } from './gallery-auth-activity.mjs';
import { decodeIdentityBlockTransaction } from './identity-block-replication.mjs';
import { decodeRefreshTokenTransaction } from './refresh-token-replication.mjs';
import { snapshotBatches, transactionBatches } from './replication-checkpoint.mjs';
import { decodeSessionRevocationTransaction } from './session-revocation-replication.mjs';
import {
  decodeWebhookReceiptTransaction,
  normalizeWebhookReceipt,
} from './webhook-replication.mjs';

const execFileAsync = promisify(execFile);
const pageSize = 64;
// Every table the application reads or writes on D1 that PostgreSQL also holds (account-snapshot.mjs
// validates each shape). Parents come before children because D1 enforces foreign keys. The finance
// source owns the credit tables and auto_top_up_attempts, which references credit_transactions.
const accountTables = [
  'profiles',
  'subscriptions',
  'dispute_events',
  'auto_top_up_settings',
  'saved_images',
  'subscription_retention_events',
  'subscription_retention_rollout',
  'processing_jobs',
  'gallery_expiry_backups',
  'billing_analytics_events',
  'billing_payment_failures',
  'revenue_recovery_intents',
  'email_provider_usage',
  'email_preferences',
  'email_lifecycle_campaigns',
  'email_queue_pruning_runs',
  'email_lifecycle_queue',
  'email_lifecycle_events',
  'email_queue_pruning_run_items',
  'gallery_expiry_notices',
  'email_logs',
  'cron_job_health',
  'provider_health_state',
  'provider_health_events',
  'browser_fingerprints',
  'free_credit_grants',
  'blog_images',
  'blog_posts',
  'sync_runs',
  'three_kings_sitemap_entries',
  'repeat_purchase_rollout',
  'auto_top_up_checkout_consents',
  'experiment_arms',
  'experiment_assignments',
  'experiment_rewards',
  'pricing_bandit_arms',
];
const financeTables = [
  'credit_transactions',
  'processing_credit_reservations',
  'auto_top_up_attempts',
];
const keyOf = accountSnapshotKey;

// --- positions -------------------------------------------------------------------------------------
export const lsnOffset = position => {
  const [upper, lower] = String(position).split('#')[0].split('/');
  if (!/^[0-9A-F]{1,8}$/i.test(upper ?? '') || !/^[0-9A-F]{1,8}$/i.test(lower ?? ''))
    throw new Error('Invalid PostgreSQL replication position');
  return (BigInt('0x' + upper) << 32n) + BigInt('0x' + lower);
};

/**
 * Index of the first snapshot page still to post. `stored` is the destination checkpoint. It must be
 * 0/0, the end of one page of this chain, or at/after the consistent point. Anything else means the
 * source changed between runs, and the driver stops instead of guessing.
 */
export function firstPendingPage(pages, stored) {
  const at = lsnOffset(stored ?? '0/0');
  if (at === 0n) return 0;
  const done = pages.findIndex(page => lsnOffset(page.position) === at);
  if (done >= 0) return done + 1;
  if (at >= lsnOffset(pages.at(-1).position)) return pages.length;
  throw new Error(
    `Stored checkpoint ${stored} is not on this snapshot's page chain; the source changed between runs`
  );
}

// --- HTTP sink -------------------------------------------------------------------------------------
export class ConflictError extends Error {}

export function createSink({
  origin,
  token,
  fetchImpl = fetch,
  attempts = 8,
  baseMs = 500,
  sleep = delay,
}) {
  async function call(method, path, body) {
    for (let attempt = 1; ; attempt++) {
      let response;
      try {
        response = await fetchImpl(new URL(path, origin), {
          method,
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          ...(body && { body: JSON.stringify(body) }),
        });
      } catch (error) {
        if (attempt >= attempts)
          throw new Error(`Operator endpoint unreachable: ${error.cause?.code ?? error.message}`);
        await sleep(Math.min(baseMs * 2 ** (attempt - 1), 15_000));
        continue;
      }
      if (response.status >= 500 || response.status === 429) {
        await response.arrayBuffer().catch(() => {});
        if (attempt >= attempts)
          throw new Error(`Operator endpoint answered ${response.status} ${attempts} times`);
        await sleep(Math.min(baseMs * 2 ** (attempt - 1), 15_000));
        continue;
      }
      const text = await response.text();
      if (response.status === 409) {
        let message = text;
        try {
          message = JSON.parse(text).error ?? text;
        } catch {}
        throw new ConflictError(String(message).slice(0, 300));
      }
      if (!response.ok) throw new Error(`Operator endpoint answered ${response.status}`);
      return text ? JSON.parse(text) : {};
    }
  }
  const importPath = '/__operator/import';
  return {
    call,
    // The stored checkpoint of a source, or null when the destination has none.
    async position(source) {
      return (
        (await call('GET', `${importPath}?source=${encodeURIComponent(source)}`)).position ?? null
      );
    },
    async info(source) {
      return call('GET', `${importPath}?source=${encodeURIComponent(source)}`);
    },
    async apply(source, batch) {
      return (await call('POST', importPath, { source, batch })).result;
    },
  };
}

// --- sources ---------------------------------------------------------------------------------------
const count = async (client, sql) => Number((await client.query(sql)).rows[0].n);
async function* keyset(client, table, key = keyOf(table)) {
  for (
    let after = null, page;
    (page = await readAccountSnapshotPage(client, table, after)).length;
    after = page.at(-1)[key]
  )
    yield page;
}
const upserts = tables => async client => ({
  total: (
    await Promise.all(
      tables.map(table => count(client, `SELECT count(*) AS n FROM public.${table}`))
    )
  ).reduce((sum, value) => sum + value, 0),
  rows: (async function* () {
    for (const table of tables)
      for await (const page of keyset(client, table))
        yield page.map(row => ({ table, kind: 'upsert', row }));
  })(),
});
const materialized = read => async client => {
  const rows = await read(client);
  return {
    total: rows.length,
    rows: (async function* () {
      yield rows;
    })(),
  };
};
const balances = async client => ({
  total: await count(client, 'SELECT count(*) AS n FROM public.profiles'),
  rows: (async function* () {
    for (let after = null, page; ; after = page.at(-1).userId) {
      page = (
        await client.query(
          `SELECT id AS "userId", subscription_credits_balance AS subscription,
             purchased_credits_balance AS purchased FROM public.profiles
           WHERE ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT ${pageSize}`,
          [after]
        )
      ).rows;
      if (!page.length) return;
      yield page;
    }
  })(),
});
const webhooks = async client => ({
  total: await count(client, 'SELECT count(*) AS n FROM public.webhook_events'),
  rows: (async function* () {
    for (let after = null, page; ; after = page.at(-1).id) {
      page = (
        await client.query(
          `SELECT id, to_jsonb(w) AS receipt FROM public.webhook_events w
           WHERE ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT ${pageSize}`,
          [after]
        )
      ).rows;
      if (!page.length) return;
      yield page.map(({ receipt }) => ({ kind: 'upsert', row: normalizeWebhookReceipt(receipt) }));
    }
  })(),
});
const revocations = materialized(async client => {
  const { rows } = await client.query(
    'SELECT user_id, created_at::text c, updated_at::text u, refreshed_at::text r FROM auth.sessions'
  );
  const best = new Map();
  for (const row of rows) {
    const value = [row.c, row.u, row.r]
      .filter(Boolean)
      .map(normalizeGalleryAuthActivity)
      .sort()
      .at(-1);
    if (value > (best.get(row.user_id) ?? '')) best.set(row.user_id, value);
  }
  return [...best].map(([userId, observedAt]) => ({ userId, observedAt }));
});
const blocks = materialized(async client =>
  (
    await client.query(
      'SELECT id, banned_until, deleted_at FROM auth.users WHERE banned_until IS NOT NULL OR deleted_at IS NOT NULL ORDER BY id'
    )
  ).rows.map(row => ({
    userId: row.id,
    bannedUntil: row.banned_until?.toISOString() ?? null,
    deleted: row.deleted_at !== null,
  }))
);

// `chain` sources load through checkpointed pages 0/0 -> consistent point. `rows` sources are idempotent
// page posts to another endpoint source; their checkpoint source only receives a marker at the end.
export const sources = [
  {
    name: 'public.account_state',
    tables: accountTables.map(table => 'public.' + table),
    decode: decodeAccountTransaction,
    plan: upserts(accountTables),
  },
  {
    name: 'public.credit_balances',
    tables: ['public.profiles'],
    decode: decodeCreditBalanceTransaction,
    plan: balances,
  },
  {
    name: 'public.credit_state',
    tables: financeTables.map(table => 'public.' + table),
    decode: decodeAccountTransaction,
    plan: upserts(financeTables),
  },
  {
    name: 'public.webhook_events',
    tables: ['public.webhook_events'],
    decode: decodeWebhookReceiptTransaction,
    plan: webhooks,
  },
  {
    name: 'auth.sessions.revocations',
    tables: ['auth.sessions'],
    decode: decodeSessionRevocationTransaction,
    plan: revocations,
  },
  {
    name: 'auth.users.blocks',
    tables: ['auth.users'],
    decode: decodeIdentityBlockTransaction,
    plan: blocks,
  },
  {
    name: 'auth.refresh_tokens',
    tables: ['auth.refresh_tokens'],
    decode: decodeRefreshTokenTransaction,
    rowsSource: 'auth.refresh_tokens.snapshot',
    plan: async client => ({
      total: await countSourceRefreshTokens(client),
      upper: await countSourceRefreshTokens(client, { includeExpired: true }),
      rows: (async function* () {
        for (
          let after = 0, page;
          (page = await readRefreshTokenSnapshotPage(client, after, 256)).length;
        ) {
          yield page;
          after = page.at(-1).id;
        }
      })(),
    }),
  },
];
export const authSnapshot = 'auth.snapshot';

// A resumed run can find sessions that expired since the first run: their tokens stay in the destination.
// Fewer than `total` is a lost token. More than `upper` (all unrevoked tokens) is a foreign one.
export const refreshParityProblem = ({ total, upper = total, live }) =>
  live < total || live > upper
    ? `parity failed: source ${total} (at most ${upper} after expiry), destination ${live}`
    : null;
const tableList = [...new Set(sources.flatMap(source => source.tables))].join(',');

// --- snapshot --------------------------------------------------------------------------------------
async function* pagesOf(rows, size) {
  let buffer = [];
  for await (const part of rows) {
    buffer.push(...part);
    while (buffer.length >= size) yield buffer.splice(0, size);
  }
  if (buffer.length) yield buffer;
}

async function inSnapshot(connect, snapshotName, work) {
  const client = await connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (snapshotName)
      try {
        await client.query(`SET TRANSACTION SNAPSHOT '${snapshotName}'`);
      } catch (error) {
        throw new Error(
          'The exported snapshot is gone. Keep `slot` running until the snapshot is complete. ' +
            `(${error.message})`
        );
      }
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } finally {
    await client.end().catch(() => {});
  }
}

/** Posts every auth user in pages of 64. `refresh` overwrites rows that changed since the first run. */
async function postAuthSnapshot({ client, sink, log, refresh = false }) {
  const started = Date.now();
  let users = 0;
  let pages = 0;
  for (let after = null, page; (page = await readAuthSnapshotPage(client, after)).length; ) {
    await sink.call('POST', '/__operator/import', {
      source: authSnapshot,
      batch: { rows: page, ...(refresh && { refresh }) },
    });
    users += page.length;
    if (++pages % 100 === 0) log(`${authSnapshot}: ${users} users`);
    after = page.at(-1).id;
  }
  return { users, seconds: (Date.now() - started) / 1000 };
}

export async function snapshotAll({ connect, sink, snapshotName, consistentPoint, only, log }) {
  const end = lsnOffset(consistentPoint);
  const report = {};
  const wanted = name => !only || only.includes(name);

  for (const source of sources.filter(item => wanted(item.name))) {
    const started = Date.now();
    const stored = await sink.position(source.name);
    if (lsnOffset(stored ?? '0/0') >= end) {
      report[source.name] = { status: 'already complete', position: stored };
      continue;
    }
    report[source.name] = await inSnapshot(connect, snapshotName, async client => {
      const { total, upper = total, rows } = await source.plan(client);
      if (source.rowsSource) {
        // Idempotent pages, no checkpoint: always repost, then prove parity, then mark the checkpoint.
        let posted = 0;
        for await (const page of pagesOf(rows, 256)) {
          await sink.call('POST', '/__operator/import', {
            source: source.rowsSource,
            batch: { rows: page },
          });
          posted += page.length;
        }
        if (posted !== total) throw new Error(`${source.name}: read ${posted} of ${total} rows`);
        const { liveTokens } = await sink.info(source.rowsSource);
        const problem = refreshParityProblem({ total, upper, live: liveTokens });
        if (problem) throw new Error(`${source.name} ${problem}`);
        const [marker] = snapshotBatches([], consistentPoint);
        await sink.apply(source.name, marker);
        return { rows: total, destinationLive: liveTokens, seconds: (Date.now() - started) / 1000 };
      }
      const batches = snapshotBatches(new Array(total), consistentPoint, pageSize);
      const from = firstPendingPage(batches, stored);
      let index = 0;
      let posted = 0;
      for await (const changes of pagesOf(rows, pageSize)) {
        const batch = batches[index];
        if (!batch || changes.length !== batch.changes.length)
          throw new Error(`${source.name}: row count changed inside the snapshot`);
        if (index >= from) {
          try {
            await sink.apply(source.name, { ...batch, changes });
          } catch (error) {
            if (error instanceof ConflictError)
              error.message += ` (page ${index + 1}, tables ${[...new Set(changes.map(change => change.table))]})`;
            throw error;
          }
          posted++;
        }
        if (++index % 200 === 0) log(`${source.name}: page ${index}/${batches.length}`);
      }
      if (index !== batches.length && total !== 0)
        throw new Error(`${source.name}: read ${index} of ${batches.length} pages`);
      if (total === 0 && from === 0) await sink.apply(source.name, batches[0]);
      return {
        rows: total,
        pages: batches.length,
        posted,
        skippedOnResume: from,
        seconds: (Date.now() - started) / 1000,
      };
    });
    log(`${source.name}: done`);
  }

  if (wanted(authSnapshot)) {
    // Idempotent one-shot, so a rerun posts every page again.
    report[authSnapshot] = await inSnapshot(connect, snapshotName, client =>
      postAuthSnapshot({ client, sink, log })
    );
    log(`${authSnapshot}: done`);
  }
  return report;
}

// --- drain -----------------------------------------------------------------------------------------
export async function drain({ db, sink, slot, consistentPoint, until = null, log, crashAfter }) {
  const positions = new Map();
  for (const source of sources) {
    const position = await sink.position(source.name);
    if (lsnOffset(position ?? '0/0') < lsnOffset(consistentPoint))
      throw new Error(
        `${source.name} has not finished its snapshot (checkpoint ${position}); run snapshot first`
      );
    positions.set(source.name, position);
  }
  const stats = Object.fromEntries(
    sources.map(source => [source.name, { transactions: 0, changes: 0, chunked: 0 }])
  );
  let lastLsn = null;
  let transactions = 0;
  for (;;) {
    const { rows } = await db.query(
      `SELECT lsn::text, data FROM pg_logical_slot_peek_changes($1, $2::pg_lsn, 1000,
         'include-lsn', 'true', 'include-timestamp', 'true', 'add-tables', $3)`,
      [slot, until, tableList]
    );
    if (rows.length === 0) break;
    for (const { lsn, data: text } of rows) {
      const data = text ? JSON.parse(text) : { change: [] };
      if (text && data.nextlsn !== lsn)
        throw new Error('wal2json position differs from the row LSN');
      for (const source of sources) {
        const change = data.change.filter(item =>
          source.tables.includes(`${item.schema}.${item.table}`)
        );
        if (change.length === 0) continue;
        // The stored checkpoint says where a source stands: "<previous>#<chunks applied>" inside a
        // transaction, the plain commit position once the transaction finished.
        const [previous] = positions.get(source.name).split('#');
        if (previous === lsn) continue;
        if (lsnOffset(previous) > lsnOffset(lsn))
          throw new Error(`${source.name} is ahead of the slot (${previous} > ${lsn})`);
        const changes = source.decode({ ...data, change });
        const batches = transactionBatches(previous, lsn, changes);
        for (const batch of batches) {
          await sink.apply(source.name, batch);
          if (
            crashAfter?.source === source.name &&
            batch.chunk === crashAfter.chunk &&
            batches.length > 1
          )
            throw new Error('simulated crash');
        }
        positions.set(source.name, lsn);
        const entry = stats[source.name];
        entry.transactions++;
        entry.changes += changes.length;
        if (batches.length > 1) entry.chunked++;
      }
      // Only now, after every source holds this transaction, may the slot discard it.
      const advanced = await db.query(
        'SELECT end_lsn::text FROM pg_replication_slot_advance($1, $2::pg_lsn)',
        [slot, lsn]
      );
      if (advanced.rows[0].end_lsn !== lsn) throw new Error('Slot did not advance to ' + lsn);
      lastLsn = lsn;
      if (++transactions % 500 === 0) log(`drained ${transactions} transactions, at ${lsn}`);
    }
  }
  return { transactions, slotAdvancedTo: lastLsn, sources: stats };
}

// --- reconcile -------------------------------------------------------------------------------------
const reconcileTables = [...accountTables, ...financeTables, 'webhook_events'];

export async function sourceAggregates(db) {
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const counts = {};
    for (const table of reconcileTables)
      counts[table] = await count(db, `SELECT count(*) AS n FROM public.${table}`);
    counts.user = await count(db, 'SELECT count(*) AS n FROM auth.users');
    // Informational: D1 keeps spent tokens and cleared blocks the source no longer lists.
    const info = {
      legacy_refresh_token_live: await countSourceRefreshTokens(db),
      legacy_identity_blocks: await count(
        db,
        'SELECT count(*) AS n FROM auth.users WHERE banned_until IS NOT NULL OR deleted_at IS NOT NULL'
      ),
    };
    const { rows } = await db.query(
      `SELECT id, subscription_credits_balance AS s, purchased_credits_balance AS p
       FROM public.profiles ORDER BY id`
    );
    const hash = createHash('sha256');
    let subscription = 0n;
    let purchased = 0n;
    for (const row of rows) {
      subscription += BigInt(row.s);
      purchased += BigInt(row.p);
      hash.update(`${row.id}:${row.s}:${row.p}\n`);
    }
    return {
      counts,
      info,
      balances: {
        accounts: rows.length,
        subscription: subscription.toString(),
        purchased: purchased.toString(),
        digest: hash.digest('hex'),
      },
    };
  } finally {
    await db.query('COMMIT');
  }
}

const destinationNames = [
  ...reconcileTables,
  'legacy_refresh_token_live',
  'legacy_identity_blocks',
  'user',
];
// One row of scalar subselects: D1 rejects a UNION ALL of more than a few terms.
const destinationCounts = `SELECT ${destinationNames
  .map(name => {
    const from = {
      legacy_refresh_token_live: 'legacy_refresh_token WHERE revoked = 0',
      user: '"user"',
    }[name];
    return `(SELECT count(*) FROM ${from ?? name}) AS ${name}`;
  })
  .join(', ')}`;

/** Destination aggregates from D1. `readD1(sql)` returns rows: `wranglerD1()` in production, Miniflare locally. */
export async function destinationAggregates(readD1) {
  const [countRow] = await readD1(destinationCounts);
  const counts = Object.fromEntries(destinationNames.map(name => [name, Number(countRow[name])]));
  const rows = await readD1(
    'SELECT user_id, subscription, purchased FROM credit_balance_projection WHERE seq = 0'
  );
  rows.sort((a, b) => (a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0));
  const hash = createHash('sha256');
  let subscription = 0n;
  let purchased = 0n;
  for (const row of rows) {
    subscription += BigInt(row.subscription);
    purchased += BigInt(row.purchased);
    hash.update(`${row.user_id}:${row.subscription}:${row.purchased}\n`);
  }
  return {
    counts,
    balances: {
      accounts: rows.length,
      subscription: subscription.toString(),
      purchased: purchased.toString(),
      digest: hash.digest('hex'),
    },
  };
}

const repoRoot = new URL('../../', import.meta.url).pathname;
/** Reads production D1 through the logged-in wrangler (OAuth). Run it with CLOUDFLARE_API_TOKEN unset. */
export function wranglerD1({ config = repoRoot + 'wrangler.json', run = execFileAsync } = {}) {
  return async sql => {
    const { stdout } = await run(
      repoRoot + 'node_modules/.bin/wrangler',
      ['d1', 'execute', 'APP_DB', '--remote', '--config', config, '--json', '--command', sql],
      { cwd: repoRoot, maxBuffer: 512 * 1024 * 1024 }
    );
    const [result] = JSON.parse(stdout);
    if (!result?.success) throw new Error('wrangler d1 execute failed');
    return result.results;
  };
}

export async function pendingTransactions(db, slot, until) {
  return (
    await db.query(
      `SELECT count(*)::int AS pending FROM pg_logical_slot_peek_changes($1, $2::pg_lsn, NULL, 'add-tables', $3)
       WHERE data <> '' AND data::jsonb -> 'change' <> '[]'::jsonb`,
      [slot, until, tableList]
    )
  ).rows[0].pending;
}

export async function reconcile({ db, sink, slot, until = null, readD1 }) {
  const source = await sourceAggregates(db);
  const checkpoints = {};
  for (const item of sources) checkpoints[item.name] = await sink.position(item.name);
  const report = {
    checkpoints,
    pendingTransactions: await pendingTransactions(db, slot, until),
    unfinishedChunks: Object.entries(checkpoints)
      .filter(([, position]) => String(position).includes('#'))
      .map(([name]) => name),
    sourceAggregates: source,
  };
  let destination;
  try {
    destination = await destinationAggregates(readD1);
  } catch (error) {
    report.destination = 'unavailable: ' + error.message.slice(0, 300);
    report.mismatches = null;
    return report;
  }
  const tables = {};
  for (const [name, value] of Object.entries(source.counts)) {
    const other = destination.counts[name];
    tables[name] = { source: value, destination: other ?? null, match: other === value };
  }
  const balances = Object.fromEntries(
    ['accounts', 'subscription', 'purchased', 'digest'].map(field => [
      field,
      {
        source: source.balances[field],
        destination: destination.balances[field],
        match: String(destination.balances[field]) === String(source.balances[field]),
      },
    ])
  );
  report.tables = tables;
  report.balances = balances;
  report.informational = Object.fromEntries(
    Object.entries(source.info).map(([name, value]) => [
      name,
      { source: value, destination: destination.counts[name] ?? null },
    ])
  );
  report.mismatches =
    Object.values(tables).filter(entry => !entry.match).length +
    Object.values(balances).filter(entry => !entry.match).length;
  return report;
}

/** After the final drain: hand every in-flight async job to the CreditAuthority through the import endpoint. */
export async function adoptJobs({ db, sink, slot, until = null }) {
  const pending = await pendingTransactions(db, slot, until);
  if (pending) throw new Error(`${pending} source transactions are not drained yet; drain first`);
  const jobs = await readInFlightAsyncJobs(db);
  for (let index = 0; index < jobs.length; index += pageSize)
    await sink.call('POST', '/__operator/import', {
      source: 'async.jobs',
      batch: { rows: jobs.slice(index, index + pageSize) },
    });
  return { jobsAdopted: jobs.length };
}

// --- verify-paying ---------------------------------------------------------------------------------
// Same payer definition as qualification/paying-user-preservation.mjs: subscribers, Stripe customers and
// users with a positive purchase or subscription grant. The SQL runs unchanged on PostgreSQL and on D1,
// one query per table, so production needs a handful of wrangler calls (no IN lists).
const payerIds = `SELECT id FROM profiles WHERE stripe_customer_id IS NOT NULL
  OR id IN (SELECT user_id FROM subscriptions)
  OR id IN (SELECT user_id FROM credit_transactions
            WHERE amount > 0 AND reference_id IS NOT NULL AND type IN ('purchase', 'subscription'))`;
export const payerTables = {
  profiles: {
    key: 'id',
    fields: ['stripe_customer_id', 'subscription_status', 'subscription_tier'],
    times: ['created_at'],
    sql: `SELECT id, stripe_customer_id, subscription_status, subscription_tier, created_at
          FROM profiles WHERE id IN (${payerIds})`,
  },
  subscriptions: {
    key: 'id',
    fields: ['user_id', 'status', 'price_id', 'cancel_at_period_end', 'scheduled_price_id'],
    times: ['current_period_start', 'current_period_end'],
    sql: `SELECT id, user_id, status, price_id, current_period_start, current_period_end,
          cancel_at_period_end, scheduled_price_id FROM subscriptions WHERE user_id IN (${payerIds})`,
  },
  saved_images: {
    key: 'id',
    fields: ['user_id', 'storage_path', 'storage_backend'],
    sql: `SELECT id, user_id, storage_path, storage_backend FROM saved_images
          WHERE user_id IN (${payerIds})`,
  },
  credit_transactions: {
    key: 'user_id',
    fields: ['n', 's'],
    numbers: ['n', 's'],
    sql: `SELECT user_id, count(*) AS n, sum(amount) AS s FROM credit_transactions
          WHERE user_id IN (${payerIds}) GROUP BY user_id`,
  },
  balances: {
    key: 'user_id',
    fields: ['subscription', 'purchased'],
    sql: `SELECT id AS user_id, subscription_credits_balance AS subscription,
          purchased_credits_balance AS purchased FROM profiles WHERE id IN (${payerIds})`,
    destinationSql: `SELECT user_id, subscription, purchased FROM credit_balance_projection
          WHERE seq = 0 AND user_id IN (${payerIds})`,
  },
};

/** Per-key comparison of two row sets. Timestamps compare as instants, booleans as 0/1. */
export function compareTable(spec, sourceRows, destinationRows) {
  const read = row =>
    JSON.stringify([
      ...spec.fields.map(field => {
        const value = row[field];
        return spec.numbers?.includes(field) || typeof value === 'boolean'
          ? Number(value)
          : (value ?? null);
      }),
      ...(spec.times ?? []).map(field =>
        row[field] == null ? null : new Date(row[field]).getTime()
      ),
    ]);
  const destination = new Map(destinationRows.map(row => [String(row[spec.key]), read(row)]));
  const keys = new Set(sourceRows.map(row => String(row[spec.key])));
  let missing = 0;
  let differing = 0;
  for (const row of sourceRows) {
    const other = destination.get(String(row[spec.key]));
    if (other === undefined) missing++;
    else if (other !== read(row)) differing++;
  }
  const extra = destinationRows.filter(row => !keys.has(String(row[spec.key]))).length;
  return {
    source: sourceRows.length,
    destination: destinationRows.length,
    missing,
    extra,
    differing,
    mismatches: missing + extra + differing,
  };
}

/** HEAD every key, `concurrency` at a time. 200 = present, 404 = missing, anything else = an error. */
export async function headObjects(keys, { fetchImpl, urlFor, concurrency = 8 }) {
  const report = { checked: 0, missingObjects: 0, headErrors: 0 };
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < keys.length) {
        const key = keys[next++];
        try {
          const { status } = await fetchImpl(urlFor(key), { method: 'HEAD' });
          if (status === 404) report.missingObjects++;
          else if (status !== 200) report.headErrors++;
        } catch {
          report.headErrors++;
        }
        report.checked++;
      }
    })
  );
  return report;
}

/** R2 HEAD client for the private bucket. Credentials come from the environment only. */
export function r2Heads(env, endpointOverride) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const { R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey } = env;
  if (!accessKeyId || !secretAccessKey || !(accountId || endpointOverride))
    throw new Error(
      'R2 HEAD needs R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and CLOUDFLARE_ACCOUNT_ID (or --skip-r2)'
    );
  const endpoint = endpointOverride ?? `https://${accountId}.r2.cloudflarestorage.com`;
  const client = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto' });
  return {
    fetchImpl: client.fetch.bind(client),
    // Gallery objects live under `saved/` in the private bucket (server/services/r2-storage.service.ts).
    urlFor: key =>
      `${endpoint}/miu-private/${`saved/${key}`.split('/').map(encodeURIComponent).join('/')}`,
  };
}

/** Compare every paying account between PostgreSQL and D1. `heads` is null when R2 HEAD is skipped. */
export async function verifyPaying({ db, readD1, heads = null }) {
  const source = {};
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    for (const [name, spec] of Object.entries(payerTables))
      source[name] = (await db.query(spec.sql)).rows;
  } finally {
    await db.query('COMMIT');
  }
  const destination = {};
  for (const [name, spec] of Object.entries(payerTables))
    destination[name] = await readD1(spec.destinationSql ?? spec.sql);
  const tables = Object.fromEntries(
    Object.entries(payerTables).map(([name, spec]) => [
      name,
      compareTable(spec, source[name], destination[name]),
    ])
  );
  const r2Rows = destination.saved_images.filter(row => row.storage_backend === 'r2');
  const r2 = heads
    ? await headObjects(
        r2Rows.map(row => row.storage_path),
        heads
      )
    : 'skipped';
  const mismatches = Object.values(tables).reduce((total, entry) => total + entry.mismatches, 0);
  return {
    payingAccounts: source.profiles.length,
    tables,
    balanceMismatches: tables.balances.mismatches,
    mismatches,
    savedImages: {
      r2Objects: r2Rows.length,
      otherBackends: destination.saved_images.length - r2Rows.length,
    },
    r2,
  };
}

/**
 * The cutover tail, run once the write fence is held: refresh auth users (new signups, changed rows),
 * drain every source to the fence LSN, adopt in-flight async jobs, reconcile, verify paying accounts.
 * It stops at the first failing step. `until` defaults to the current WAL position, which is the fence
 * LSN only when no source writer is still running.
 */
export async function runFinal({
  connect,
  sink,
  slot,
  consistentPoint,
  until = null,
  readD1,
  heads = null,
  log,
}) {
  const started = Date.now();
  const steps = {};
  const fail = (name, message) =>
    Object.assign(new Error(`final stopped at ${name}: ${message}`), { step: name, steps });
  const step = async (name, work, problem = () => null) => {
    const at = Date.now();
    try {
      steps[name] = { ...(await work()), seconds: (Date.now() - at) / 1000 };
    } catch (error) {
      throw error instanceof ConflictError ? error : fail(name, error.message);
    }
    const message = problem(steps[name]);
    if (message) throw fail(name, message);
  };
  const db = await connect();
  try {
    await step('authSnapshot', () =>
      inSnapshot(connect, null, client => postAuthSnapshot({ client, sink, log, refresh: true }))
    );
    // The fence LSN comes after the auth refresh, so every auth change the refresh missed is in the WAL
    // up to it and the drain applies it. A rerun (for example after the cutover version deploys, before
    // recover-forward) takes a new LSN and only moves the small tail.
    until ??= (await db.query('SELECT pg_current_wal_lsn()::text AS lsn')).rows[0].lsn;
    steps.fenceLsn = until;
    await step('drain', () => drain({ db, sink, slot, consistentPoint, until, log }));
    await step('adoptJobs', () => adoptJobs({ db, sink, slot, until }));
    await step(
      'reconcile',
      () => reconcile({ db, sink, slot, until, readD1 }),
      r =>
        r.mismatches === null
          ? 'destination unreadable'
          : r.mismatches || r.pendingTransactions || r.unfinishedChunks.length
            ? `${r.mismatches} mismatches, ${r.pendingTransactions} pending transactions, ${r.unfinishedChunks.length} unfinished chunks`
            : null
    );
    await step(
      'verifyPaying',
      () => verifyPaying({ db, readD1, heads }),
      v =>
        v.mismatches || v.r2.missingObjects || v.r2.headErrors
          ? `${v.mismatches} mismatches, ${v.r2.missingObjects ?? 0} missing objects, ${v.r2.headErrors ?? 0} HEAD errors`
          : null
    );
  } finally {
    await db.end().catch(() => {});
  }
  return { fenceLsn: until, steps, seconds: (Date.now() - started) / 1000 };
}

// --- CLI -------------------------------------------------------------------------------------------
const slotName = /^[a-z0-9_]{1,63}$/;
const snapshotId = /^[0-9A-F-]+$/i;

async function connectTo(env, variable, replication = false) {
  const url = env[variable];
  if (!url) throw new Error(`Environment variable ${variable} is empty or unset`);
  const client = new pg.Client({
    connectionString: url,
    application_name: 'miu-production-handoff',
    ...(replication && { replication: 'database' }),
  });
  client.on('error', () => {});
  await client.connect();
  if (!replication)
    await client.query('SET statement_timeout = 0; SET idle_in_transaction_session_timeout = 0');
  return client;
}

export async function main(argv, env = process.env) {
  const {
    positionals: [command],
    values: v,
  } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      pg: { type: 'string' },
      origin: { type: 'string' },
      'token-file': { type: 'string' },
      slot: { type: 'string', default: 'miu_cutover' },
      'snapshot-name': { type: 'string' },
      'consistent-point': { type: 'string' },
      'until-lsn': { type: 'string' },
      only: { type: 'string' },
      yes: { type: 'boolean' },
      'wrangler-config': { type: 'string' },
      'crash-after': { type: 'string' },
      'skip-r2': { type: 'boolean' },
      'r2-endpoint': { type: 'string' },
    },
  });
  const log = message => console.error(message);
  const print = value => console.log(JSON.stringify(value, null, 2));
  if (!slotName.test(v.slot)) throw new Error('Invalid slot name');
  if (!v.pg) throw new Error('--pg <environment variable name> is required');
  const connect = (replication = false) => connectTo(env, v.pg, replication);
  const sink = () => {
    if (!v.origin || !v['token-file']) throw new Error('--origin and --token-file are required');
    return readFile(v['token-file'], 'utf8').then(token =>
      createSink({ origin: v.origin, token: token.trim() })
    );
  };
  const need = (value, flag) => {
    if (!value) throw new Error(`${flag} is required`);
    return value;
  };

  if (command === 'slot') {
    const db = await connect();
    const {
      rows: [existing],
    } = await db.query(
      `SELECT plugin, active, confirmed_flush_lsn::text AS lsn, restart_lsn::text AS restart
       FROM pg_replication_slots WHERE slot_name = $1`,
      [v.slot]
    );
    await db.end();
    if (existing) {
      if (existing.plugin !== 'wal2json') throw new Error('Slot exists with another plugin');
      print({
        slot: v.slot,
        created: false,
        confirmedFlushLsn: existing.lsn,
        active: existing.active,
      });
      return 0;
    }
    const replication = await connect(true);
    const {
      rows: [slot],
    } = await replication.query(
      `CREATE_REPLICATION_SLOT ${v.slot} LOGICAL wal2json (SNAPSHOT 'export')`
    );
    print({
      slot: v.slot,
      created: true,
      consistentPoint: slot.consistent_point,
      snapshotName: slot.snapshot_name,
      holding: 'keep this process running until `snapshot` completes; Ctrl-C releases the snapshot',
    });
    await new Promise(resolve => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
    await replication.end().catch(() => {});
    return 0;
  }

  if (command === 'snapshot') {
    const name = need(v['snapshot-name'], '--snapshot-name');
    if (!snapshotId.test(name)) throw new Error('Invalid snapshot name');
    const point = need(v['consistent-point'], '--consistent-point');
    lsnOffset(point);
    const target = await sink();
    const started = Date.now();
    const report = await snapshotAll({
      connect: () => connect(),
      sink: target,
      snapshotName: name,
      consistentPoint: point,
      only: v.only?.split(','),
      log,
    });
    print({ consistentPoint: point, sources: report, seconds: (Date.now() - started) / 1000 });
    return 0;
  }

  if (command === 'drain') {
    const target = await sink();
    const db = await connect();
    try {
      const started = Date.now();
      const crash = v['crash-after']?.split(':');
      const report = await drain({
        db,
        sink: target,
        slot: v.slot,
        consistentPoint: need(v['consistent-point'], '--consistent-point'),
        until: v['until-lsn'] ?? null,
        log,
        crashAfter: crash && { source: crash[0], chunk: Number(crash[1]) },
      });
      print({ ...report, seconds: (Date.now() - started) / 1000 });
      return 0;
    } finally {
      await db.end().catch(() => {});
    }
  }

  if (command === 'reconcile') {
    const target = await sink();
    const db = await connect();
    try {
      const report = await reconcile({
        db,
        sink: target,
        slot: v.slot,
        until: v['until-lsn'] ?? null,
        readD1: wranglerD1({ config: v['wrangler-config'] ?? undefined }),
      });
      print(report);
      if (report.mismatches === null) return 2;
      return report.mismatches || report.pendingTransactions || report.unfinishedChunks.length
        ? 1
        : 0;
    } finally {
      await db.end().catch(() => {});
    }
  }

  if (command === 'adopt-jobs') {
    const target = await sink();
    const db = await connect();
    try {
      print(await adoptJobs({ db, sink: target, slot: v.slot, until: v['until-lsn'] ?? null }));
      return 0;
    } finally {
      await db.end().catch(() => {});
    }
  }

  if (command === 'verify-paying') {
    const heads = v['skip-r2'] ? null : r2Heads(env, v['r2-endpoint']);
    const db = await connect();
    try {
      const report = await verifyPaying({
        db,
        readD1: wranglerD1({ config: v['wrangler-config'] ?? undefined }),
        heads,
      });
      print(report);
      return report.mismatches || report.r2.missingObjects || report.r2.headErrors ? 1 : 0;
    } finally {
      await db.end().catch(() => {});
    }
  }

  if (command === 'final') {
    const target = await sink();
    try {
      print(
        await runFinal({
          connect: () => connect(),
          sink: target,
          slot: v.slot,
          consistentPoint: need(v['consistent-point'], '--consistent-point'),
          until: v['until-lsn'] ?? null,
          readD1: wranglerD1({ config: v['wrangler-config'] ?? undefined }),
          heads: v['skip-r2'] ? null : r2Heads(env, v['r2-endpoint']),
          log,
        })
      );
      return 0;
    } catch (error) {
      if (error instanceof ConflictError || !error.steps) throw error;
      print({ failedStep: error.step, error: error.message, steps: error.steps });
      return 1;
    }
  }

  if (command === 'drop-slot') {
    if (!v.yes) throw new Error('drop-slot needs --yes');
    const db = await connect();
    await db.query('SELECT pg_drop_replication_slot($1)', [v.slot]);
    await db.end();
    print({ slot: v.slot, dropped: true });
    return 0;
  }

  throw new Error(
    'Usage: production-handoff.mjs slot|snapshot|drain|reconcile|adopt-jobs|verify-paying|final|drop-slot --pg <ENV>'
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    error => {
      // Messages never carry the connection string or the token.
      console.error(
        JSON.stringify({
          error: error instanceof ConflictError ? 'checkpoint conflict, stop' : 'failed',
          message: error.message,
        })
      );
      process.exit(error instanceof ConflictError ? 3 : 1);
    }
  );
}
