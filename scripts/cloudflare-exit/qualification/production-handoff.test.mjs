import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snapshotBatches } from '../replication-checkpoint.mjs';
import { createHash } from 'node:crypto';
import {
  ConflictError,
  createSink,
  destinationAggregates,
  firstPendingPage,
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
