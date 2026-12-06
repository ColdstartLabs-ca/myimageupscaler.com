import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { exerciseFinanceCycle } from './finance-workload.mjs';

const { values: options } = parseArgs({
  options: {
    url: { type: 'string' },
    'token-file': { type: 'string' },
    'observed-peak-rps': { type: 'string' },
    duration: { type: 'string', default: '1800' },
    users: { type: 'string', default: '16' },
    'auth-samples': { type: 'string', default: '3' },
    'baseline-file': { type: 'string' },
    'monthly-finance-requests': { type: 'string' },
    'd1-baseline-bytes': { type: 'string' },
    'growth-multiple': { type: 'string', default: '1' },
    'd1-only': { type: 'boolean' },
  },
});

function positive(key, integer = false) {
  const value = Number(options[key]);
  assert(
    value > 0 && Number.isFinite(value) && (!integer || Number.isSafeInteger(value)),
    `Invalid --${key}`
  );
  return value;
}

const origin = new URL(options.url);
assert(['http:', 'https:'].includes(origin.protocol) && !origin.username && !origin.password);
assert(
  origin.protocol === 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)
);
const token = (await readFile(options['token-file'], 'utf8')).trim();
assert(token, 'Empty qualification token');
const duration = positive('duration', true);
const userCount = positive('users', true);
const authCount = positive('auth-samples', true);
assert(authCount <= userCount);
const observedPeakRps = positive('observed-peak-rps');
const targetFinanceRps = observedPeakRps * 2;
const cycleCount = Math.floor((duration * targetFinanceRps) / 8);
assert(cycleCount, 'Duration and RPS must fit at least one 8-request cycle');
const baseline = options['baseline-file']
  ? JSON.parse(await readFile(options['baseline-file'], 'utf8'))
  : null;
const growthMultiple = positive('growth-multiple');
const monthlyRequests = options['monthly-finance-requests']
  ? positive('monthly-finance-requests', true) * growthMultiple
  : null;
const baselineD1Bytes = options['d1-baseline-bytes'] ? positive('d1-baseline-bytes', true) : null;

const health = await fetch(new URL('/health', origin), { redirect: 'error' });
assert.deepEqual(await health.json(), { fixtureOnly: true, architecture: 'sqlite-do-d1' });

const runId = randomUUID();
const sample = { subscription: 3, purchased: 24 };
const users = Array.from({ length: userCount }, () => randomUUID());
const expected = new Map();
const latencies = new Map();
const doUsage = { rowsRead: 0, rowsWritten: 0 };
const directD1Usage = { rowsRead: 0, rowsWritten: 0 };
const d1Only = options['d1-only'];
const finance = (operation, body, metric) =>
  post(`${d1Only ? 'option-b' : 'finance'}/${operation}`, body, metric);
const ts = () => new Date().toISOString();
console.error(
  JSON.stringify({ runId, targetFinanceRps, durationSeconds: duration, userCount, authCount })
);

async function post(path, body, metric) {
  const url = new URL(`/${path}`, origin);
  url.searchParams.set('qualificationRun', runId);
  if (metric) url.searchParams.set('qualificationMetric', metric);
  const started = performance.now();
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ runId, ...body }),
    signal: AbortSignal.timeout(30_000),
  });
  const value = await response.json();
  assert(
    response.ok,
    `${path} returned ${response.status}: ${value.outcome ?? value.error ?? 'unknown'}`
  );
  if (metric) {
    const times = latencies.get(metric) ?? [];
    times.push(performance.now() - started);
    latencies.set(metric, times);
    if (value.doUsage) {
      doUsage.rowsRead += value.doUsage.rowsRead;
      doUsage.rowsWritten += value.doUsage.rowsWritten;
    }
    if (value.d1Usage) {
      directD1Usage.rowsRead += value.d1Usage.rowsRead;
      directD1Usage.rowsWritten += value.d1Usage.rowsWritten;
    }
  }
  return value;
}

async function waitForProjection(maxSeconds = 120) {
  const started = performance.now();
  while (performance.now() - started < maxSeconds * 1000) {
    const audit = await finance('audit', { after: 0 });
    if (d1Only || audit.pending === 0) return { ...audit, waitMs: performance.now() - started };
    await sleep(1000);
  }
  throw new Error('Durable outbox did not drain automatically');
}

for (let offset = 0; offset < users.length; offset += 32) {
  await Promise.all(
    users.slice(offset, offset + 32).map(async userId => {
      const seed = await finance('seed', { userId, ...sample });
      assert.deepEqual(
        { outcome: seed.outcome, userId: seed.userId },
        { outcome: 'imported', userId }
      );
      expected.set(`seed:${userId}`, {
        userId,
        subscriptionDelta: sample.subscription,
        purchasedDelta: sample.purchased,
      });
    })
  );
}
const authFixtures = await Promise.all(
  users.slice(0, authCount).map(async userId => {
    const fixture = await post('auth/seed', { userId });
    assert.equal(fixture.userId, userId);
    return fixture;
  })
);
const initial = await waitForProjection();

async function exerciseAuth() {
  for (const { userId, email } of authFixtures) {
    const credentials = { email, password: 'qualification-fixture-only' };
    const legacy = await post('auth/login', credentials, 'bcrypt-login');
    assert.deepEqual(legacy, { userId, algorithm: 'bcrypt', upgraded: true });
    const next = await post('auth/login', credentials, 'scrypt-login');
    assert.deepEqual(next, { userId, algorithm: 'scrypt', upgraded: false });
  }
}

async function exerciseCycle(index) {
  const events = await exerciseFinanceCycle(
    (operation, body) => finance(operation, body, operation),
    {
      userId: users[index % users.length],
      reference: `pi_test_${index.toString(36)}`,
      jobId: randomUUID(),
    }
  );
  for (const [key, event] of events) expected.set(key, event);
}

const startedAt = ts();
const started = performance.now();
const interval = 8_000 / targetFinanceRps;
const active = new Set();
const activeByUser = new Map();
let failure;
const auth = exerciseAuth().catch(error => {
  failure ??= error;
});
for (let index = 0; index < cycleCount && !failure; index++) {
  const delay = started + interval * index - performance.now();
  if (delay > 0) await sleep(delay);
  if (active.size >= 128) await Promise.race(active);
  // Keep each profile's expected fixture balance bounded even during overlapping cycles.
  const previous = activeByUser.get(users[index % users.length]);
  if (previous) await previous;
  const current = exerciseCycle(index)
    .catch(error => {
      failure ??= error;
    })
    .finally(() => active.delete(current));
  active.add(current);
  activeByUser.set(users[index % users.length], current);
}

await Promise.all([...active, auth]);
if (failure) throw failure;
const remainder = started + duration * 1000 - performance.now();
if (remainder > 0) await sleep(remainder);
const elapsedSeconds = (performance.now() - started) / 1000;
const endedAt = ts();
const final = await waitForProjection();

let after = 0;
let committedLedgerEvents = 0;
const reconstructed = new Map();
for (let page = final; page.authoritative.length; page = await finance('audit', { after })) {
  if (!d1Only)
    assert.deepEqual(
      page.projected,
      page.authoritative,
      'D1 projection differs from authoritative SQLite ledger'
    );
  for (const { seq, payload } of page.authoritative) {
    assert(d1Only ? seq > after : seq === after + 1, 'Unexpected ledger sequence');
    after = seq;
    committedLedgerEvents++;
    const event = JSON.parse(payload);
    assert.equal(event.runId, runId);
    const key = `${event.operation}:${event.reference}`;
    const expectedEvent = expected.get(key);
    assert(expectedEvent, `Unexpected or repeated event ${key}`);
    for (const [field, value] of Object.entries(expectedEvent))
      assert.equal(event[field], value, `${key} ${field}`);
    expected.delete(key);
    const prior = reconstructed.get(event.userId) ?? { subscription: 0, purchased: 0 };
    const subscription = prior.subscription + event.subscriptionDelta;
    const purchased = prior.purchased + event.purchasedDelta;
    if (!d1Only) {
      assert.equal(event.subscription, subscription);
      assert.equal(event.purchased, purchased);
    }
    assert(subscription >= 0 && purchased >= 0);
    reconstructed.set(event.userId, { subscription, purchased });
  }
}
assert.equal(expected.size, 0, 'Committed operation missing from the ledger');
if (!d1Only) {
  const extra = await finance('audit', { after });
  assert.deepEqual(extra.projected, [], 'Unexpected D1 events beyond the authoritative ledger');
}
for (let offset = 0; offset < users.length; offset += 32) {
  await Promise.all(
    users.slice(offset, offset + 32).map(async userId => {
      const snapshot = await finance('account', { userId });
      assert.deepEqual(reconstructed.get(userId), sample);
      assert.deepEqual(snapshot.account, { ...sample, batchCount: 0 });
      if (!d1Only) assert.deepEqual(snapshot.projected, sample);
    })
  );
}

const requestCount = cycleCount * 8;
const d1Usage = d1Only
  ? {
      ...directD1Usage,
      bytes: Math.max(0, final.d1Bytes - initial.d1Bytes),
    }
  : {
      rowsRead: final.d1Usage.rows_read - initial.d1Usage.rows_read,
      rowsWritten: final.d1Usage.rows_written - initial.d1Usage.rows_written,
      bytes: Math.max(0, final.d1Usage.size_bytes - initial.d1Usage.size_bytes),
    };
const round = number => Number(number.toFixed(3));
const routeLatency = Object.fromEntries(
  [...latencies].map(([route, times]) => {
    times.sort((a, b) => a - b);
    const p95 = round(times[Math.ceil(times.length * 0.95) - 1]);
    const baselineP95 = baseline?.[route];
    return [
      route,
      {
        samples: times.length,
        p95Ms: p95,
        baselineP95Ms: Number.isFinite(baselineP95) ? baselineP95 : null,
        within20Percent: Number.isFinite(baselineP95) ? p95 <= baselineP95 * 1.2 : null,
      },
    ];
  })
);
const monthlyD1 = monthlyRequests && {
  rowsRead: Math.ceil((d1Usage.rowsRead / requestCount) * monthlyRequests),
  rowsWritten: Math.ceil((d1Usage.rowsWritten / requestCount) * monthlyRequests),
  bytesAt12Months:
    baselineD1Bytes &&
    baselineD1Bytes + Math.ceil(Math.max((d1Usage.bytes / requestCount) * monthlyRequests * 12, 0)),
};

console.log(
  JSON.stringify(
    {
      runId,
      architecture: d1Only ? 'd1-only' : 'sqlite-do-d1',
      startedAt,
      endedAt,
      elapsedSeconds: round(elapsedSeconds),
      observedPeakRps,
      targetFinanceRps,
      actualFinanceRps: round(requestCount / elapsedSeconds),
      userCount,
      completedCycles: cycleCount,
      committedLedgerEvents,
      pendingOutbox: final.pending,
      outboxDrainMs: round(final.waitMs),
      routeLatency,
      doSqlRowsFromFinancialRequests: doUsage,
      doBytes: final.doBytes,
      d1FinanceUsage: d1Usage,
      d1FinanceOnlyProjection: monthlyD1 && {
        ...monthlyD1,
        monthlyRequests,
        includedShare: {
          reads: monthlyD1.rowsRead / 25_000_000_000,
          writes: monthlyD1.rowsWritten / 50_000_000,
          storage: monthlyD1.bytesAt12Months && monthlyD1.bytesAt12Months / 10_000_000_000,
        },
      },
      cpu: { status: 'requires Cloudflare invocation logs', filter: `qualificationRun=${runId}` },
    },
    null,
    2
  )
);

if (requestCount / elapsedSeconds < targetFinanceRps * 0.95) {
  throw new Error('Sustained financial request rate fell below 95% of target');
}
assert(
  Object.values(routeLatency).every(route => route.within20Percent !== false),
  'p95 exceeded a supplied baseline by more than 20%'
);
