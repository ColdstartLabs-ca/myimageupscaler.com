import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import {
  applyAccountBatch,
  applyFinanceBatch,
  decodeAccountTransaction,
  readAccountSnapshot,
} from '../account-snapshot.mjs';
import {
  applyCreditBalanceBatch,
  decodeCreditBalanceTransaction,
} from '../credit-balance-replication.mjs';
import {
  applyIdentityBlockBatch,
  decodeIdentityBlockTransaction,
} from '../identity-block-replication.mjs';
import {
  applySessionRevocationBatch,
  decodeSessionRevocationTransaction,
} from '../session-revocation-replication.mjs';
import {
  applyWebhookReceiptBatch,
  decodeWebhookReceiptTransaction,
  normalizeWebhookReceipt,
} from '../webhook-replication.mjs';
import {
  assertRefreshTokenParity,
  countSourceRefreshTokens,
  hashRefreshToken,
  readRefreshTokenSnapshotPage,
} from '../auth-snapshot.mjs';
import {
  applyRefreshTokenBatch,
  decodeRefreshTokenTransaction,
} from '../refresh-token-replication.mjs';
import { normalizeGalleryAuthActivity } from '../gallery-auth-activity.mjs';
import { snapshotBatches, transactionBatches } from '../replication-checkpoint.mjs';
import * as postgres from './postgres-control.ts';

const started = Date.now();
const [schemaArchive] = process.argv.slice(2);
assert(schemaArchive, 'Pass a verified pg_dump archive for a disposable schema-only restore');
const { startPostgresControl } = postgres.default ?? postgres;
const fixture = await startPostgresControl(schemaArchive, true);
const { database } = fixture;
// The fence terminates pooled sessions on purpose.
database.on('error', () => {});
const id = () => randomUUID();
const [A, B, C, S, T, X, Y, Z] = Array.from({ length: 8 }, id);
const at = '2026-12-04T08:00:00.123456Z';
const longDescription = randomBytes(12_000).toString('hex');
const usageId = id();
const bonusId = id();
const jobId = id();
const subA = 'sub_handoff_' + A;
const [s1, s2, s3, s4, t1] = Array.from({ length: 5 }, id);
const migrations = [
  '0001_webhook_events',
  '0002_migration_checkpoints',
  '0003_credit_projection',
  '0004_processing_credit_reservations',
  '0005_account_reads',
  '0006_async_reservation_context',
  '0007_async_prediction_id',
  '0008_async_observation_state',
  '0009_async_delivery_completion',
  '0010_async_recovery_discovery',
  '0011_async_observation_lease',
  '0012_native_auth',
  '0013_legacy_session_link',
  '0014_legacy_session_revocations',
  '0015_legacy_session_replication_checkpoint',
  '0016_account_replication_checkpoint',
  '0017_legacy_identity_blocks',
  '0032_gallery_auth_activity',
  '0035_async_hard_worker_observation',
  '0048_dispute_events',
  '0050_credit_replication_checkpoint',
  '0051_legacy_balance_checkpoint',
  '0057_legacy_refresh_tokens',
];

let runtime;
try {
  // 1. Destination: ONE D1 and ONE CreditAuthority for all six writers.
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
    'qualification'
  );
  for (const file of migrations) {
    const sql = await readFile(
      new URL('../../../d1/migrations/' + file + '.sql', import.meta.url),
      'utf8'
    );
    const statements = /TRIGGER/.test(sql) ? sql.trim().split('\n\n') : sql.split(';');
    await d1.batch(
      statements
        .map(value => value.trim())
        .filter(Boolean)
        .map(value => d1.prepare(value))
    );
  }
  const checkpoint = async source =>
    d1
      .prepare('SELECT position FROM migration_checkpoints WHERE source=?')
      .bind(source)
      .first('position');
  const d1Rows = async sql => (await d1.prepare(sql).all()).results;

  // The restored image lacks the GoTrue session, ban and refresh-token session columns the auth writers read.
  await database.query(`
    ALTER TABLE auth.users ADD COLUMN banned_until timestamptz, ADD COLUMN deleted_at timestamptz;
    CREATE TABLE auth.sessions (
      id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      created_at timestamptz, updated_at timestamptz, refreshed_at timestamp, not_after timestamptz
    );
    ALTER TABLE auth.refresh_tokens
      ADD COLUMN session_id uuid REFERENCES auth.sessions(id) ON DELETE CASCADE`);
  const tx = async work => {
    const client = await database.connect();
    try {
      await client.query("BEGIN; SELECT set_config('app.trusted_credit_operation', 'true', true)");
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
  const q = (client, sql, params) => client.query(sql, params);
  const ledger = (client, ledgerId, user, amount, type, reference, description) =>
    q(
      client,
      `INSERT INTO public.credit_transactions (id,user_id,amount,type,reference_id,description,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [ledgerId, user, amount, type, reference, description, at]
    );
  const subscription = (client, subId, user, status = 'active') =>
    q(
      client,
      `INSERT INTO public.subscriptions (id,user_id,status,price_id,current_period_start,current_period_end,created_at,updated_at)
      VALUES ($1,$2,$3,'price_test_pro',$4,'2027-01-04T08:00:00Z',$4,$4)`,
      [subId, user, status, at]
    );
  const webhook = (client, eventId, payload = { n: 1 }) =>
    q(
      client,
      "INSERT INTO public.webhook_events (event_id,event_type,payload) VALUES ($1,'invoice.paid',$2)",
      [eventId, payload]
    );
  const ban = (client, user, until, deleted = null) =>
    q(client, 'UPDATE auth.users SET banned_until=$2, deleted_at=$3 WHERE id=$1', [
      user,
      until,
      deleted,
    ]);

  // Session activity and revocation ledgers are the expected values for the delete-only stream.
  const activity = new Map();
  const revoked = new Map();
  const observe = ({ rows }) => {
    for (const row of rows) {
      const best = [row.c, row.u, row.r]
        .filter(Boolean)
        .map(normalizeGalleryAuthActivity)
        .sort()
        .at(-1);
      if (best > (activity.get(row.user_id) ?? '')) activity.set(row.user_id, best);
    }
  };
  const session = async (client, sessionId, user, created, refreshed = null) =>
    observe(
      await q(
        client,
        `INSERT INTO auth.sessions (id,user_id,created_at,updated_at,refreshed_at) VALUES ($1,$2,$3,$3,$4)
      RETURNING user_id, created_at::text c, updated_at::text u, refreshed_at::text r`,
        [sessionId, user, created, refreshed]
      )
    );
  const refresh = async (client, sessionId, when) =>
    observe(
      await q(
        client,
        `UPDATE auth.sessions SET updated_at=$2, refreshed_at=$3 WHERE id=$1
      RETURNING user_id, created_at::text c, updated_at::text u, refreshed_at::text r`,
        [sessionId, when, when.slice(0, 19)]
      )
    );
  const revoke = async (sessionId, ...more) => {
    const before = Date.now() - 1000;
    await tx(async client => {
      await q(client, 'DELETE FROM auth.sessions WHERE id = ANY($1::uuid[])', [
        [sessionId, ...more],
      ]);
    });
    for (const revokedId of [sessionId, ...more])
      revoked.set(revokedId, [before, Date.now() + 1000]);
  };

  // Refresh tokens that must end revoked in D1: rotated, revoked in place, or deleted with their session.
  const spent = new Set();
  const liveTokens = new Map();
  const refreshToken = async (client, sessionId, user, token, revoked = false) => {
    const {
      rows: [row],
    } = await q(
      client,
      'INSERT INTO auth.refresh_tokens (token,user_id,revoked,session_id) VALUES ($1,$2,$3,$4) RETURNING id',
      [token, user, revoked, sessionId]
    );
    if (!revoked) liveTokens.set(token, Number(row.id));
    return Number(row.id);
  };
  const spend = async (client, token) => {
    await q(client, 'UPDATE auth.refresh_tokens SET revoked=true WHERE token=$1', [token]);
    spent.add(liveTokens.get(token));
    liveTokens.delete(token);
  };
  const sessionTokens = new Map([
    [s2, ['rt-s2-live']],
    [s3, ['rt-s3-live']],
  ]);
  const spendWithSession = sessionId => {
    for (const token of sessionTokens.get(sessionId) ?? []) {
      spent.add(liveTokens.get(token));
      liveTokens.delete(token);
    }
  };

  // Base state before any slot exists.
  const bulk = Array.from({ length: 150 }, id);
  for (const user of [A, B, S, T, X, Y, Z, ...bulk])
    await fixture.invoke('seed', { userId: user, subscription: 10, purchased: 2 });
  for (const user of [S, T]) {
    await d1
      .prepare('INSERT INTO "user" VALUES (?, ?, ?, 1, NULL, ?, ?)')
      .bind(user, 'Fixture', user + '@example.test', at, at)
      .run();
  }
  await tx(async client => {
    await subscription(client, subA, A);
    await q(
      client,
      `INSERT INTO public.dispute_events (dispute_id,user_id,charge_id,amount_cents,credits_held,status,created_at,updated_at)
      VALUES ('dp_handoff',$1,'ch_handoff',1900,100,'created',$2,$2)`,
      [A, at]
    );
    await ledger(client, usageId, A, -3, 'usage', 'handoff-usage', longDescription);
    await ledger(client, bonusId, A, 2, 'bonus', null, 'temporary bonus');
    await ledger(client, id(), A, 6, 'purchase', 'pi_test_handoff_base', 'base purchase');
    await q(
      client,
      `INSERT INTO public.processing_credit_reservations
      (job_id,user_id,usage_transaction_id,amount,consumed_subscription,consumed_purchased,created_at,updated_at)
      VALUES ($1,$2,$3,3,2,1,$4,$4)`,
      [jobId, A, usageId, at]
    );
    await webhook(client, 'evt_a');
    await webhook(client, 'evt_b');
    await session(client, s1, S, '2026-12-04 05:00:00.123456+00');
    await session(client, s2, S, '2026-12-04 05:10:00.000001+00', '2026-12-04 05:20:00.5');
    await ban(client, X, '2030-01-01T00:00:00.123Z');
    await refreshToken(client, s1, S, 'rt-s1-live');
    await refreshToken(client, s2, S, 'rt-s2-live');
    await refreshToken(client, s1, S, 'rt-s1-old', true);
  });

  // 2. One slot and one exported snapshot for six sources. Each "between" write commits after the export and before the import.
  const read = (table, connection) => readAccountSnapshot(connection, table);
  const upserts = async (connection, tables) =>
    (
      await Promise.all(
        tables.map(async table =>
          (await read(table, connection)).map(row => ({ table, kind: 'upsert', row }))
        )
      )
    ).flat();
  const sources = [
    {
      name: 'public.account_state',
      tables: 'public.profiles,public.subscriptions,public.dispute_events',
      snapshot: connection => upserts(connection, ['profiles', 'subscriptions', 'dispute_events']),
      decode: decodeAccountTransaction,
      apply: batch => applyAccountBatch(d1, batch),
      between: () => tx(client => subscription(client, 'sub_between_' + A, A)),
    },
    {
      name: 'public.credit_balances',
      tables: 'public.profiles',
      snapshot: async connection =>
        (
          await connection.query(`SELECT id AS "userId", subscription_credits_balance AS subscription,
        purchased_credits_balance AS purchased FROM public.profiles ORDER BY id`)
        ).rows,
      decode: decodeCreditBalanceTransaction,
      apply: batch => applyCreditBalanceBatch(d1, authority, batch),
      between: () => fixture.invoke('seed', { userId: C, subscription: 9, purchased: 3 }),
    },
    {
      name: 'public.credit_state',
      tables: 'public.credit_transactions,public.processing_credit_reservations',
      snapshot: connection =>
        upserts(connection, ['credit_transactions', 'processing_credit_reservations']),
      decode: decodeAccountTransaction,
      apply: batch => applyFinanceBatch(d1, batch, authority),
      between: () =>
        tx(client => ledger(client, id(), A, 5, 'bonus', null, 'committed after snapshot export')),
    },
    {
      name: 'public.webhook_events',
      tables: 'public.webhook_events',
      snapshot: async connection =>
        (
          await connection.query(
            'SELECT to_jsonb(w) AS receipt FROM public.webhook_events w ORDER BY event_id'
          )
        ).rows.map(({ receipt }) => ({ kind: 'upsert', row: normalizeWebhookReceipt(receipt) })),
      decode: decodeWebhookReceiptTransaction,
      apply: batch => applyWebhookReceiptBatch(d1, batch),
      between: () => tx(client => webhook(client, 'evt_between_export_import')),
    },
    {
      name: 'auth.sessions.revocations',
      tables: 'auth.sessions',
      snapshot: async connection => {
        const { rows } = await connection.query(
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
      },
      decode: decodeSessionRevocationTransaction,
      apply: batch => applySessionRevocationBatch(d1, batch),
      between: () => tx(client => session(client, t1, T, '2026-12-04 06:00:00.000001+00')),
    },
    {
      name: 'auth.refresh_tokens',
      tables: 'auth.refresh_tokens',
      snapshot: async connection => {
        const hashes = [];
        for (
          let after = 0, page;
          (page = await readRefreshTokenSnapshotPage(connection, after, 2)).length;
        ) {
          hashes.push(...page);
          after = page.at(-1).id;
        }
        refreshSource.parityCount = await countSourceRefreshTokens(connection);
        return hashes.map(row => ({
          id: row.id,
          tokenHash: row.token_hash,
          userId: row.user_id,
          sessionId: row.session_id,
          revoked: false,
        }));
      },
      decode: decodeRefreshTokenTransaction,
      apply: batch => applyRefreshTokenBatch(d1, batch),
      between: () => tx(client => refreshToken(client, s1, S, 'rt-s1-between')),
    },
    {
      name: 'auth.users.blocks',
      tables: 'auth.users',
      snapshot: async connection =>
        (
          await connection.query(
            'SELECT id, banned_until, deleted_at FROM auth.users WHERE banned_until IS NOT NULL OR deleted_at IS NOT NULL'
          )
        ).rows.map(row => ({
          userId: row.id,
          bannedUntil: row.banned_until?.toISOString() ?? null,
          deleted: row.deleted_at !== null,
        })),
      decode: decodeIdentityBlockTransaction,
      apply: batch => applyIdentityBlockBatch(d1, batch),
      between: () => tx(client => ban(client, Y, '2030-02-02T00:00:00.456Z')),
    },
  ];
  const refreshSource = sources.find(source => source.name === 'auth.refresh_tokens');
  const blocked = new Set([X, Y, Z]);
  // Production allows five replication slots, so ONE slot feeds every source. Its exported snapshot
  // and consistent point serve all of them, and each transaction is routed by table.
  const slotName = 'miu_handoff';
  const tableList = [...new Set(sources.flatMap(source => source.tables.split(',')))].join(',');
  const replication = fixture.replicationConnection();
  try {
    await replication.connect();
    const {
      rows: [slot],
    } = await replication.query(
      `CREATE_REPLICATION_SLOT ${slotName} LOGICAL wal2json (SNAPSHOT 'export')`
    );
    assert.match(slot.snapshot_name, /^[0-9A-F-]+$/i);
    for (const source of sources) {
      Object.assign(source, { slot: slotName, changes: 0, transactions: 0 });
      source.cursor = slot.consistent_point;
      await source.between();
    }
    for (const source of sources) {
      const reader = await database.connect();
      try {
        await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await reader.query(`SET TRANSACTION SNAPSHOT '${slot.snapshot_name}'`);
        source.initial = await source.snapshot(reader);
        await reader.query('COMMIT');
      } finally {
        reader.release(true);
      }
    }
  } finally {
    await replication.end();
  }
  for (const source of sources) {
    source.snapshotRows = source.initial.length;
    // The CreditAuthority accepts at most 64 changes per batch, so a real snapshot loads in chained pages.
    for (const batch of snapshotBatches(source.initial, source.cursor))
      assert.equal(await source.apply(batch), 'applied', source.name);
  }
  // Parity at the consistent point: D1 holds exactly the live tokens the source reported.
  await assertRefreshTokenParity(d1, refreshSource.parityCount);

  // 3. Drain the slot: route each transaction's changes to the sources that own their tables. Each
  // source applies and verifies its D1 checkpoint, replay-checks, and the slot advances last.
  async function drainAll(upto = null, crash = null) {
    // Each peek is bounded; the slot advances after every transaction, so the loop ends when it is empty.
    for (;;) {
      const { rows } = await database.query(
        `SELECT lsn::text, data::jsonb FROM pg_logical_slot_peek_changes(
        $1, $2::pg_lsn, 1000, 'include-lsn', 'true', 'include-timestamp', 'true', 'add-tables', $3)`,
        [slotName, upto, tableList]
      );
      if (rows.length === 0) return;
      for (const { lsn, data } of rows) {
        assert.equal(data.nextlsn, lsn);
        for (const source of sources) {
          const owned = source.tables.split(',');
          const change = data.change.filter(item => owned.includes(`${item.schema}.${item.table}`));
          if (change.length === 0) continue;
          // The stored checkpoint, not process memory, says where this source stands: "<previous>#<chunks
          // applied>" inside a transaction, the plain commit position once the transaction finished.
          const [previous, applied = '0'] = (await checkpoint(source.name)).split('#');
          if (previous === lsn) continue;
          const changes = source.decode({ ...data, change });
          // A transaction can exceed one batch; its chunks share the commit position.
          const batches = transactionBatches(previous, lsn, changes);
          for (const batch of batches) {
            const outcome = batch.chunk < Number(applied) ? 'replayed' : 'applied';
            assert.equal(await source.apply(batch), outcome, source.name);
            source.lastBatch = batch;
            if (crash?.source === source.name && batches.length > 1 && batch.chunk === crash.chunk)
              throw new Error('simulated crash');
          }
          if (batches.length > 1) {
            source.chunked = batches;
            source.chunkedTransactions = (source.chunkedTransactions ?? 0) + 1;
          }
          assert.equal(await checkpoint(source.name), lsn);
          source.lastApplied = lsn;
          source.transactions++;
          source.changes += changes.length;
        }
        const advanced = await database.query(
          'SELECT end_lsn::text FROM pg_replication_slot_advance($1, $2::pg_lsn)',
          [slotName, lsn]
        );
        assert.equal(advanced.rows[0].end_lsn, lsn);
      }
    }
  }

  // 4. Two delta cycles across every source.
  await tx(async client => {
    await q(client, 'UPDATE public.credit_transactions SET reference_id=$2 WHERE id=$1', [
      usageId,
      'handoff-usage-changed',
    ]);
    await q(client, 'DELETE FROM public.credit_transactions WHERE id=$1', [bonusId]);
    await q(
      client,
      "UPDATE public.processing_credit_reservations SET status='completed', completed_at=$2, updated_at=$2 WHERE job_id=$1",
      [jobId, at]
    );
    await q(
      client,
      'UPDATE public.profiles SET subscription_credits_balance=7, purchased_credits_balance=5 WHERE id=$1',
      [A]
    );
    await q(
      client,
      "UPDATE public.subscriptions SET status='past_due', cancel_at_period_end=true, updated_at=$2 WHERE id=$1",
      [subA, at]
    );
    await q(
      client,
      "UPDATE public.dispute_events SET status='won', updated_at=$1 WHERE dispute_id='dp_handoff'",
      [at]
    );
    await q(client, 'DELETE FROM public.profiles WHERE id=$1', [B]);
    // Rotation: the old token is revoked and its successor issued in one transaction.
    await spend(client, 'rt-s1-live');
    await refreshToken(client, s1, S, 'rt-s1-rotated');
  });
  await tx(async client => {
    await q(
      client,
      "UPDATE public.webhook_events SET status='completed', payload=NULL WHERE event_id='evt_a'"
    );
    await q(client, "DELETE FROM public.webhook_events WHERE event_id='evt_b'");
    await webhook(client, 'evt_c', { sample: randomBytes(12_000).toString('hex') });
    await session(client, s3, S, '2026-12-04 07:00:00.000002+00');
    await refresh(client, s1, '2026-12-04 07:30:00.250000+00');
    await ban(client, X, '2031-01-01T00:00:00.789Z');
    await refreshToken(client, s3, S, 'rt-s3-live');
  });
  await revoke(s2);
  spendWithSession(s2);
  await drainAll();

  await tx(async client => {
    const refundId = id();
    await ledger(client, refundId, A, 3, 'refund', 'handoff-refund', 'synthetic refund');
    await q(
      client,
      "UPDATE public.processing_credit_reservations SET status='refunded', refund_transaction_id=$2, refunded_at=$3, updated_at=$3 WHERE job_id=$1",
      [jobId, refundId, at]
    );
    await q(client, 'UPDATE public.profiles SET purchased_credits_balance=6 WHERE id=$1', [C]);
    await q(client, "UPDATE public.profiles SET role='admin', updated_at=$2 WHERE id=$1", [A, at]);
    await q(client, 'UPDATE public.profiles SET subscription_credits_balance=8 WHERE id=$1', [C]);
    await subscription(client, 'sub_c_' + C, C, 'trialing');
    await q(
      client,
      "UPDATE public.webhook_events SET status='failed', retry_count=1 WHERE event_id='evt_c'"
    );
    await q(client, "DELETE FROM public.webhook_events WHERE event_id='evt_a'");
    await webhook(client, 'evt_d', { retry: true });
    await session(client, s4, T, '2026-12-04 08:15:00.000003+00');
    await ban(client, X, null);
    await ban(client, Y, '2030-02-02T00:00:00.456Z', '2026-12-04T08:30:00.321Z');
    await refreshToken(client, s4, T, 'rt-s4-live');
    // Revocation in place: the session stays, the token is spent.
    await spend(client, 'rt-s1-rotated');
  });
  await revoke(s3);
  spendWithSession(s3);
  await drainAll();

  // Cycle 3: ONE transaction rewrites 150 profiles, which is 150 changes for the balance source and
  // 150 for the account source. Each splits into three chunks. The balance source crashes after its
  // first chunk; the restart reads the stored checkpoint and resumes there.
  await tx(client =>
    q(
      client,
      `UPDATE public.profiles SET subscription_credits_balance = subscription_credits_balance + 3,
         purchased_credits_balance = purchased_credits_balance + 4, updated_at = $2 WHERE id = ANY($1::uuid[])`,
      [bulk, at]
    )
  );
  await assert.rejects(
    drainAll(null, { source: 'public.credit_balances', chunk: 0 }),
    /simulated crash/
  );
  const [, crashedChunks] = (await checkpoint('public.credit_balances')).split('#');
  assert.equal(crashedChunks, '1', 'the crash left the balance checkpoint after chunk 1');
  await drainAll();
  for (const source of sources.filter(item => item.chunked)) {
    assert.equal(source.chunked.length, 3, source.name);
    for (const batch of source.chunked)
      assert.equal(await source.apply(batch), 'replayed', source.name);
  }
  assert.deepEqual(
    sources.filter(item => item.chunked).map(item => item.name),
    ['public.account_state', 'public.credit_balances']
  );

  // 5. Fence. These commit just before it, one transaction per source, so the final drain has real work.
  await tx(client =>
    q(
      client,
      'UPDATE public.profiles SET subscription_credits_balance=1, purchased_credits_balance=9 WHERE id=$1',
      [C]
    )
  );
  await tx(client => subscription(client, 'sub_final_' + A, A));
  await tx(client =>
    ledger(client, id(), A, 4, 'purchase', 'pi_test_handoff_final', 'final purchase')
  );
  await tx(client => webhook(client, 'evt_final'));
  await tx(client => refreshToken(client, s4, T, 'rt-s4-final'));
  await tx(client => session(client, id(), S, '2026-12-04 09:00:00.000004+00'));
  await revoke(t1);
  await tx(client => ban(client, Z, '2030-03-03T00:00:00.999Z'));
  blocked.add(Y);

  const fencer = await database.connect();
  await fencer.query('ALTER DATABASE postgres SET default_transaction_read_only = on');
  await fencer.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'`);
  fencer.release(true);
  let writeRejected;
  for (let attempt = 0; attempt < 20 && !writeRejected; attempt++) {
    await delay(100);
    try {
      await database.query(
        "INSERT INTO public.webhook_events (event_id, event_type) VALUES ('evt_after_fence', 'invoice.paid')"
      );
      assert.fail('A write after the fence committed');
    } catch (error) {
      if (error.code === '25006') writeRejected = error.message;
      else if (error.code !== '57P01') throw error; // 57P01: a terminated pooled session, retry
    }
  }
  assert.match(writeRejected ?? '', /read-only transaction/);
  const [{ lsn: fenceLsn }] = (await database.query('SELECT pg_current_wal_lsn()::text AS lsn'))
    .rows;

  // 6. Final drain up to L, then prove nothing at or below L remains and nothing slipped past the fence.
  await drainAll(fenceLsn);
  const pending = async (source, upto) =>
    (
      await database.query(
        `SELECT count(*)::int AS count FROM pg_logical_slot_peek_changes($1, $2::pg_lsn, NULL, 'add-tables', $3)
       WHERE data <> '' AND data::jsonb -> 'change' <> '[]'::jsonb`,
        [source.slot, upto, source.tables]
      )
    ).rows[0].count;
  const lsnOf = text =>
    BigInt('0x' + text.split('/')[0]) * 2n ** 32n + BigInt('0x' + text.split('/')[1]);
  for (const source of sources) {
    assert.equal(await checkpoint(source.name), source.lastApplied, source.name + ' checkpoint');
    assert(lsnOf(source.lastApplied) <= lsnOf(fenceLsn), source.name + ' applied past the fence');
    assert.equal(await pending(source, fenceLsn), 0, source.name + ' has changes at or below L');
    assert.equal(await pending(source, null), 0, source.name + ' has changes after the fence');
    assert.equal(await source.apply(source.lastBatch), 'replayed', source.name);
    // A Durable Object rejection reaches Node through Miniflare's proxy without its message.
    const expected = source.name === 'public.credit_balances' ? undefined : /checkpoint mismatch/i;
    await assert.rejects(source.apply({ ...source.lastBatch, changes: [] }), expected, source.name);
    assert.equal(await checkpoint(source.name), source.lastApplied);
  }

  // 7. Reconciliation: every table each applier owns, PostgreSQL against D1 (and DO pools).
  const canonical = row =>
    Object.fromEntries(
      Object.entries(row)
        // D1-only columns: production profiles never had dispute_status.
        .filter(([name]) => !['observation_version', 'dispute_status'].includes(name))
        .map(([name, value]) => {
          if (typeof value === 'boolean') return [name, Number(value)];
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
  const compare = (source, destination, key) => {
    const rest = new Map(destination.map(row => [key(row), row]));
    const samples = [];
    for (const row of source) {
      const other = rest.get(key(row));
      rest.delete(key(row));
      if (!other) samples.push({ key: key(row), missing: true });
      else
        for (const field of new Set([...Object.keys(row), ...Object.keys(other)]))
          if (!isDeepStrictEqual(row[field], other[field]))
            samples.push({ key: key(row), field, source: row[field], destination: other[field] });
    }
    for (const extra of rest.keys()) samples.push({ key: extra, unexpected: true });
    return {
      sourceRows: source.length,
      destinationRows: destination.length,
      mismatches: samples.length,
      ...(samples.length && { samples: samples.slice(0, 5) }),
    };
  };
  const tables = {};
  for (const [table, column] of [
    ['profiles', 'id'],
    ['subscriptions', 'id'],
    ['dispute_events', 'id'],
    ['credit_transactions', 'id'],
    ['processing_credit_reservations', 'job_id'],
  ]) {
    tables[table] = compare(
      (await read(table, database)).map(canonical),
      (await d1Rows(`SELECT * FROM ${table} ORDER BY ${column}`)).map(canonical),
      row => row[column]
    );
  }
  tables.webhook_events = compare(
    (await database.query('SELECT to_jsonb(w) AS receipt FROM public.webhook_events w')).rows.map(
      ({ receipt }) => normalizeWebhookReceipt(receipt)
    ),
    (await d1Rows('SELECT * FROM webhook_events')).map(row => ({
      ...row,
      payload: row.payload === null ? null : JSON.parse(row.payload),
      recoverable: row.recoverable === null ? null : Boolean(row.recoverable),
    })),
    row => row.id
  );
  const balances = (
    await database.query(`SELECT id AS "userId", subscription_credits_balance AS subscription,
    purchased_credits_balance AS purchased FROM public.profiles`)
  ).rows;
  tables.credit_balance_projection = compare(
    balances,
    await d1Rows(
      'SELECT user_id AS userId, subscription, purchased FROM credit_balance_projection WHERE seq=0'
    ),
    row => row.userId
  );
  const pools = [];
  for (const { userId } of balances)
    pools.push({ userId, ...(await authority.readBalancePools(userId)) });
  tables.credit_authority_pools = compare(balances, pools, row => row.userId);
  await assert.rejects(authority.readBalancePools(B)); // message is lost in Miniflare's proxy
  tables.legacy_session_revocations = compare(
    [...revoked.keys()].map(sessionId => ({ session_id: sessionId, inWindow: true })),
    (await d1Rows('SELECT session_id, revoked_at FROM legacy_session_revocations')).map(row => ({
      session_id: row.session_id,
      inWindow:
        Date.parse(row.revoked_at) >= revoked.get(row.session_id)?.[0] &&
        Date.parse(row.revoked_at) <= revoked.get(row.session_id)?.[1],
    })),
    row => row.session_id
  );
  tables.gallery_auth_activity = compare(
    [...activity].map(([user_id, observed_at]) => ({ user_id, observed_at })),
    await d1Rows('SELECT user_id, observed_at FROM gallery_auth_activity'),
    row => row.user_id
  );
  const authUsers = (
    await database.query(
      'SELECT id, banned_until, deleted_at FROM auth.users WHERE id = ANY($1::uuid[])',
      [[...blocked]]
    )
  ).rows;
  tables.legacy_identity_blocks = compare(
    authUsers.map(row => ({
      user_id: row.id,
      banned_until: row.banned_until?.toISOString() ?? null,
      deleted: Number(row.deleted_at !== null),
    })),
    await d1Rows('SELECT user_id, banned_until, deleted FROM legacy_identity_blocks'),
    row => row.user_id
  );

  const liveSource = await database.query(
    'SELECT id, token, user_id, session_id FROM auth.refresh_tokens WHERE revoked = false'
  );
  tables.legacy_refresh_token_live = compare(
    await Promise.all(
      liveSource.rows.map(async row => ({
        id: Number(row.id),
        token_hash: await hashRefreshToken(row.token),
        user_id: row.user_id,
        session_id: row.session_id,
      }))
    ),
    (
      await d1Rows(
        'SELECT source_id AS id, token_hash, user_id, session_id FROM legacy_refresh_token WHERE revoked = 0'
      )
    ).map(row => ({ ...row })),
    row => row.id
  );
  tables.legacy_refresh_token_spent = compare(
    [...spent].map(id => ({ id })),
    await d1Rows('SELECT source_id AS id FROM legacy_refresh_token WHERE revoked = 1'),
    row => row.id
  );
  assert.equal(
    (await d1Rows('SELECT count(*) AS n FROM legacy_refresh_token WHERE revoked = 2'))[0].n,
    0
  );

  const total = key => Object.values(tables).reduce((sum, table) => sum + table[key], 0);
  const finals = Object.fromEntries(
    await Promise.all(sources.map(async source => [source.name, await checkpoint(source.name)]))
  );
  const report = {
    target: 'workerd',
    fenceLsn,
    writeAfterFence: writeRejected,
    sources: Object.fromEntries(
      sources.map(source => [
        source.name,
        {
          slot: source.slot,
          finalCheckpoint: finals[source.name],
          snapshotRows: source.snapshotRows,
          transactions: source.transactions,
          changesApplied: source.changes,
          chunkedTransactions: source.chunkedTransactions ?? 0,
          replay: 'replayed',
          alteredReplay: 'rejected',
        },
      ])
    ),
    tables,
    totals: {
      sources: sources.length,
      tables: Object.keys(tables).length,
      sourceRows: total('sourceRows'),
      destinationRows: total('destinationRows'),
      changesApplied: sources.reduce((sum, source) => sum + source.changes, 0),
      mismatches: total('mismatches'),
    },
    wallClockSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
  };
  console.log(JSON.stringify(report, null, 2));
  if (report.totals.mismatches) process.exitCode = 1;
} finally {
  try {
    await runtime?.dispose();
  } finally {
    await fixture.close();
  }
}
