import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { exerciseFinanceCycle } from './finance-workload.mjs';
import { startPostgresControl } from './postgres-control.ts';
import { installD1Finance } from './d1-only.mjs';

const [schemaArchive] = process.argv.slice(2);
assert(
  schemaArchive,
  'Pass the path to a verified pg_dump archive for an isolated schema-only restore'
);
const sample = { subscription: 3, purchased: 24 };
const token = 'synthetic-staging-fixture';
const measuredCycles = 64;
const warmCycles = 16;
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('worker.mjs', import.meta.url))],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'esm',
  external: ['cloudflare:*', 'node:*'],
});
const mf = new Miniflare({
  modules: true,
  script: outputFiles[0].text,
  compatibilityDate: '2026-02-24',
  compatibilityFlags: ['nodejs_compat'],
  durableObjects: { FINANCE: { className: 'Finance', useSQLite: true } },
  d1Databases: ['QUALIFICATION_DB', 'COMPARATOR_DB'],
  bindings: { QUALIFICATION_TOKEN: token },
});
let control;
let postgresServer;
let postgresError;
try {
  const d1 = await mf.getD1Database('QUALIFICATION_DB');
  const schema = await readFile(new URL('finance.sql', import.meta.url), 'utf8');
  await d1.batch(
    schema
      .split(';')
      .map(sql => sql.trim())
      .filter(Boolean)
      .map(sql => d1.prepare(sql))
  );
  await installD1Finance(await mf.getD1Database('COMPARATOR_DB'));
  control = await startPostgresControl(schemaArchive);
  postgresServer = createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${token}` || request.method !== 'POST') {
      response.writeHead(401).end();
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const result = await control.invoke(
        new URL(request.url, 'http://localhost').pathname.split('/').at(-1),
        JSON.parse(Buffer.concat(chunks).toString('utf8'))
      );
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
    } catch (error) {
      postgresError ??= error;
      response.writeHead(500).end();
    }
  });
  postgresServer.listen(0, '127.0.0.1');
  await once(postgresServer, 'listening');
  const origins = {
    doD1: await mf.ready,
    d1Only: await mf.ready,
    postgres: `http://127.0.0.1:${postgresServer.address().port}`,
  };
  const rounds = [];
  for (const order of [
    ['doD1', 'd1Only', 'postgres'],
    ['d1Only', 'postgres', 'doD1'],
    ['postgres', 'doD1', 'd1Only'],
  ]) {
    const users = Array.from({ length: warmCycles }, () => randomUUID());
    const cycles = Array.from({ length: warmCycles + measuredCycles }, (_, index) => ({
      userId: users[index % users.length],
      reference: `pi_test_${randomUUID().replaceAll('-', '')}`,
      jobId: randomUUID(),
    }));
    const results = {};
    for (const lane of order) {
      console.error(`Measuring ${lane}, round ${rounds.length + 1}`);
      results[lane] = await measure(lane, origins[lane], users, cycles);
    }
    rounds.push({ order, ...results });
  }
  const comparisons = Object.fromEntries(
    ['doD1', 'd1Only'].map(lane => [
      lane,
      Object.fromEntries(
        Object.keys(rounds[0][lane].timing).map(operation => [
          operation,
          rounds.map(round => {
            const ratio =
              round[lane].timing[operation].p95Ms / round.postgres.timing[operation].p95Ms;
            return { ratio, within20Percent: ratio <= 1.2 };
          }),
        ])
      ),
    ])
  );
  console.log(JSON.stringify({ rounds, comparisons }, null, 2));
} finally {
  if (postgresServer?.listening) {
    postgresServer.closeAllConnections();
    await new Promise((resolve, reject) =>
      postgresServer.close(error => (error ? reject(error) : resolve()))
    );
  }
  await Promise.all([mf.dispose(), control?.close()]);
}

async function measure(lane, origin, users, cycles) {
  const runId = randomUUID();
  const timings = new Map();
  const path = lane === 'd1Only' ? 'option-b' : 'finance';
  async function call(operation, body, timed = false) {
    const started = performance.now();
    const response = await fetch(new URL(`/${path}/${operation}`, origin), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ runId, ...body }),
      signal: AbortSignal.timeout(10_000),
    });
    if (lane === 'postgres' && postgresError) throw postgresError;
    assert.equal(response.status, 200, `${lane} ${operation}`);
    const result = await response.json();
    if (timed) {
      const samples = timings.get(operation) ?? [];
      samples.push(performance.now() - started);
      timings.set(operation, samples);
    }
    return result;
  }

  const expected = new Map();
  for (const userId of users) {
    assert.equal((await call('seed', { userId, ...sample })).outcome, 'imported');
    expected.set(`seed:${userId}`, { userId, subscriptionDelta: 3, purchasedDelta: 24 });
  }
  async function cycle(input, timed) {
    const events = await exerciseFinanceCycle(
      (operation, body) => call(operation, body, timed),
      input
    );
    for (const [key, event] of events) expected.set(key, event);
  }
  for (const input of cycles.slice(0, warmCycles)) await cycle(input, false);

  const started = performance.now();
  let maxLaunchDelayMs = 0;
  const active = new Map();
  const errors = [];
  for (const [index, input] of cycles.slice(warmCycles).entries()) {
    const target = started + index * 1000;
    const delay = target - performance.now();
    if (delay > 0) await sleep(delay);
    await active.get(input.userId);
    maxLaunchDelayMs = Math.max(maxLaunchDelayMs, performance.now() - target);
    if (errors.length > 0) break;
    active.set(
      input.userId,
      cycle(input, true).catch(error => {
        errors.push(error);
      })
    );
  }
  await Promise.all(active.values());
  if (errors.length > 0) throw errors[0];
  const requestCount = measuredCycles * 8;
  const durationMs = Math.max(performance.now() - started, measuredCycles * 1000);
  await sleep(Math.max(0, started + durationMs - performance.now()));
  assert(maxLaunchDelayMs <= 100, `Missed the cycle launch by ${maxLaunchDelayMs} ms`);

  if (lane !== 'postgres') {
    if (lane === 'doD1') {
      while ((await call('flush', {})).delivered) {}
    }
    let after = 0;
    for (;;) {
      const { authoritative, projected, pending } = await call('audit', { after });
      if (lane === 'doD1') {
        assert.equal(pending, 0);
        assert.deepEqual(projected, authoritative);
      }
      if (!authoritative.length) break;
      for (const { seq, payload } of authoritative) {
        const event = JSON.parse(payload);
        assert.equal(event.runId, runId);
        assert(lane === 'doD1' ? seq === after + 1 : seq > after);
        after = seq;
        const key = `${event.operation}:${event.reference}`;
        const expectedEvent = expected.get(key);
        assert(expectedEvent, `Unexpected ledger event ${key}`);
        for (const [field, value] of Object.entries(expectedEvent))
          assert.equal(event[field], value, `${key} ${field}`);
        expected.delete(key);
      }
    }
    assert.equal(expected.size, 0);
  } else {
    const count = cycles.length;
    assert.deepEqual(await call('audit', { userIds: users }), {
      accounts: users.length,
      ledger: { grant: count, admit: count, refund: count, clawback: count },
      claims: { grant: count, clawback: count },
      reservations: { total: count, refunded: count, attempts: count },
    });
  }
  for (const userId of users) {
    const result = await call('account', { userId });
    assert.deepEqual(result.account, { ...sample, batchCount: 0 });
    if (lane === 'doD1') assert.deepEqual(result.projected, sample);
  }
  return {
    requestCount,
    requestsPerSecond: (requestCount * 1000) / durationMs,
    maxLaunchDelayMs,
    timing: Object.fromEntries(
      [...timings].map(([operation, times]) => {
        assert.equal(times.length, measuredCycles * 2);
        times.sort((a, b) => a - b);
        return [
          operation,
          { samples: times.length, p95Ms: times[Math.ceil(times.length * 0.95) - 1] },
        ];
      })
    ),
  };
}
