import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snapshotBatches } from '../replication-checkpoint.mjs';
import { createHash } from 'node:crypto';
import {
  ConflictError,
  createSink,
  destinationAggregates,
  compareTable,
  firstPendingPage,
  headObjects,
  payerTables,
  r2Heads,
  refreshParityProblem,
  wranglerD1,
} from '../production-handoff.mjs';

const reply = (status, body) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });
const sink = (fetchImpl, attempts = 4) =>
  createSink({
    origin: 'https://example.test',
    token: 'secret-token',
    fetchImpl,
    attempts,
    sleep: async () => {},
  });

test('the sink sends the operator token and retries 5xx and network errors', async () => {
  const calls = [];
  const answers = [
    () => reply(503),
    () => Promise.reject(new TypeError('fetch failed')),
    () => reply(200, { result: 'applied' }),
  ];
  const target = sink(async (url, init) => {
    calls.push([String(url), init.method, init.headers.authorization]);
    return answers[calls.length - 1]();
  });
  assert.equal(
    await target.apply('public.account_state', {
      previousPosition: '0/0',
      position: '0/1',
      changes: [],
    }),
    'applied'
  );
  assert.equal(calls.length, 3);
  assert.deepEqual(new Set(calls.map(call => call[2])), new Set(['Bearer secret-token']));
});

test('a 409 stops at once and is never retried', async () => {
  let calls = 0;
  const target = sink(async () => {
    calls++;
    return reply(409, { error: 'Replication checkpoint mismatch for public.account_state' });
  });
  await assert.rejects(target.apply('public.account_state', {}), error => {
    assert(error instanceof ConflictError);
    assert.match(error.message, /checkpoint mismatch/);
    return true;
  });
  assert.equal(calls, 1);
});

test('retries end, and the error never carries the token', async () => {
  const target = sink(async () => reply(500), 3);
  await assert.rejects(target.position('public.account_state'), error => {
    assert.doesNotMatch(error.message, /secret-token/);
    return /500 3 times/.test(error.message);
  });
});

test('position reads the stored checkpoint and maps a missing one to null', async () => {
  const target = sink(async url => {
    assert.match(String(url), /\/__operator\/import\?source=auth\.users\.blocks$/);
    return reply(200, { position: null });
  });
  assert.equal(await target.position('auth.users.blocks'), null);
});

test('resume starts after the last stored page, and a checkpoint off the chain is refused', () => {
  const pages = snapshotBatches(new Array(200), '1/0'); // 4 pages ending at 1/0
  assert.equal(pages.length, 4);
  assert.equal(firstPendingPage(pages, null), 0);
  assert.equal(firstPendingPage(pages, '0/0'), 0);
  assert.equal(firstPendingPage(pages, pages[1].position), 2);
  assert.equal(firstPendingPage(pages, '1/0'), 4);
  assert.equal(firstPendingPage(pages, '1/5#1'), 4);
  assert.throws(() => firstPendingPage(pages, '0/12345'), /not on this snapshot's page chain/);
});

test('destination aggregates come from D1 rows and digest the balances in user order', async () => {
  const queries = [];
  const counted = ['webhook_events', 'subscriptions'];
  const readD1 = async sql => {
    queries.push(sql);
    if (/^SELECT \(SELECT count/.test(sql)) {
      assert(!/UNION/i.test(sql), 'D1 rejects wide compound selects');
      return [{ ...Object.fromEntries(counted.map(name => [name, 0])), profiles: 2, user: 2 }];
    }
    return [
      { user_id: 'b', subscription: 5, purchased: 1 },
      { user_id: 'a', subscription: 3, purchased: 2 },
    ];
  };
  const result = await destinationAggregates(readD1);
  assert.equal(result.counts.profiles, 2);
  assert.equal(result.counts.user, 2);
  assert.equal(result.counts.webhook_events, 0);
  assert.deepEqual(
    { ...result.balances, digest: undefined },
    { accounts: 2, subscription: '8', purchased: '3', digest: undefined }
  );
  assert.equal(result.balances.digest, createHash('sha256').update('a:3:2\nb:5:1\n').digest('hex'));
  assert(
    queries.every(sql => /^SELECT/.test(sql)),
    'only reads reach D1'
  );
});

test('wranglerD1 runs a remote read-only command and returns the rows', async () => {
  let call;
  const readD1 = wranglerD1({
    config: '/repo/wrangler.json',
    run: async (...args) => {
      call = args;
      return { stdout: JSON.stringify([{ success: true, results: [{ n: 1 }] }]) };
    },
  });
  assert.deepEqual(await readD1('SELECT 1 AS n'), [{ n: 1 }]);
  assert(call[1].includes('--remote') && call[1].includes('--json') && call[1].includes('APP_DB'));
  const failing = wranglerD1({
    run: async () => ({ stdout: JSON.stringify([{ success: false }]) }),
  });
  await assert.rejects(failing('SELECT 1'), /wrangler d1 execute failed/);
});

test('compareTable matches instants, booleans and numeric strings, and counts missing, extra and differing', () => {
  const spec = payerTables.subscriptions;
  const row = (id, extra = {}) => ({
    id,
    user_id: 'u',
    status: 'active',
    price_id: 'p',
    cancel_at_period_end: false,
    scheduled_price_id: null,
    current_period_start: new Date('2026-01-01T00:00:00Z'),
    current_period_end: new Date('2026-02-01T00:00:00Z'),
    ...extra,
  });
  const d1 = (id, extra = {}) =>
    row(id, {
      cancel_at_period_end: 0,
      current_period_start: '2026-01-01T00:00:00.000Z',
      current_period_end: '2026-02-01T00:00:00.000Z',
      ...extra,
    });
  assert.deepEqual(
    compareTable(
      spec,
      [row('a'), row('b'), row('c')],
      [d1('a'), d1('b', { price_id: 'x' }), d1('z')]
    ),
    {
      source: 3,
      destination: 3,
      missing: 1,
      extra: 1,
      differing: 1,
      mismatches: 3,
    }
  );
  const sums = payerTables.credit_transactions;
  assert.equal(
    compareTable(sums, [{ user_id: 'u', n: '3', s: '40' }], [{ user_id: 'u', n: 3, s: 40 }])
      .mismatches,
    0
  );
});

test('headObjects counts present, missing and failing objects with at most 8 in flight', async () => {
  let inFlight = 0;
  let peak = 0;
  const keys = Array.from({ length: 40 }, (_, i) => `k${i}`);
  const report = await headObjects(keys, {
    urlFor: key => key,
    fetchImpl: async key => {
      peak = Math.max(peak, ++inFlight);
      await new Promise(resolve => setTimeout(resolve, 1));
      inFlight--;
      if (key === 'k3') return { status: 404 };
      if (key === 'k4') return { status: 403 };
      if (key === 'k5') throw new TypeError('fetch failed');
      return { status: 200 };
    },
  });
  assert.deepEqual(report, { checked: 40, missingObjects: 1, headErrors: 2 });
  assert(peak <= 8 && peak > 1, 'concurrency ' + peak);
});

test('r2Heads signs a HEAD for the private bucket saved/ prefix and needs credentials', async () => {
  assert.throws(() => r2Heads({}), /R2_ACCESS_KEY_ID/);
  const heads = r2Heads({
    R2_ACCESS_KEY_ID: 'id',
    R2_SECRET_ACCESS_KEY: 'secret',
    CLOUDFLARE_ACCOUNT_ID: 'acct',
  });
  assert.equal(
    heads.urlFor('u1/a b.png'),
    'https://acct.r2.cloudflarestorage.com/miu-private/saved/u1/a%20b.png'
  );
});

test('refresh token parity survives a session that expired between two snapshot runs', () => {
  assert.equal(refreshParityProblem({ total: 10, upper: 10, live: 10 }), null);
  // Run 1 imported 10 tokens, one session expired, run 2 sees 9 live and 10 unrevoked.
  assert.equal(refreshParityProblem({ total: 9, upper: 10, live: 10 }), null);
  assert.match(refreshParityProblem({ total: 10, upper: 10, live: 9 }), /parity failed/);
  assert.match(refreshParityProblem({ total: 9, upper: 10, live: 11 }), /parity failed/);
});
