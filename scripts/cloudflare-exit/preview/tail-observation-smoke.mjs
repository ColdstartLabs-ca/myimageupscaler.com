import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const [operator, cronSecret] = await Promise.all(
  process.argv.slice(2, 4).map(async path => (await readFile(path, 'utf8')).trim())
);
const post = (path, body, headers) =>
  fetch(origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
async function authority(method, ...args) {
  const response = await post(
    '/__preview/credit-authority',
    { method, args },
    {
      authorization: 'Bearer ' + operator,
    }
  );
  assert.equal(response.status, 200, method);
  return response.json();
}
const userId = randomUUID();
const jobId = randomUUID();
const workerRay = 'synthetic-' + randomUUID();
const deliveryToken = randomUUID();
const tail = (rayId, secret = cronSecret) =>
  post(
    '/api/cron/upscale-tail-refund',
    { jobId, rayId, outcome: 'exceededCpu' },
    {
      'x-cron-secret': secret,
    }
  );
assert.equal((await tail(workerRay, 'incorrect')).status, 401);
await authority('importBalances', userId, 1, 1);
const job = await authority('admitAsyncJob', {
  userId,
  jobId,
  workerRay,
  fingerprint: 'a'.repeat(64),
  storagePath: userId + '/tail-fixture.webp',
  model: 'real-esrgan',
  tier: 'quick',
  resultContext: { fixture: true },
  amount: 1,
  batchLimit: 1,
  deliveryToken,
  deliveryHash: createHash('sha256').update(deliveryToken).digest('hex'),
});
assert.equal(job.outcome, 'admitted');
assert.deepEqual(job.balance, { subscription: 0, purchased: 1, total: 1 });
const read = () => authority('readAsyncJob', userId, jobId);
const wrongRay = await tail('another-ray');
assert.equal(wrongRay.status, 200);
assert.deepEqual(await wrongRay.json(), { success: true, refunded: false });
assert.equal((await read()).reservation.hard_worker_outcome, undefined);

const responses = await Promise.all(Array.from({ length: 8 }, () => tail(workerRay)));
for (const response of responses) {
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, refunded: false });
}
const observed = await read();
assert.equal(observed.reservation.hard_worker_outcome, 'tail_observed_exceededCpu');
assert.ok(Number.isFinite(Date.parse(observed.reservation.hard_worker_observed_at)));
assert.equal(observed.reservation.status, 'processing');
assert.deepEqual(observed.balance, job.balance);
await authority('flush');

const final = await authority(
  'applyAsyncObservation',
  userId,
  jobId,
  job.reservation.attempt_id,
  null,
  {
    status: 'failed',
    failureMessage: 'Synthetic settlement after Tail observation',
  }
);
assert.equal(final.transitioned, true);
assert.deepEqual(final.balance, { subscription: 1, purchased: 1, total: 2 });
await authority('flush');
const repeat = await tail(workerRay);
assert.equal(repeat.status, 200);
assert.deepEqual(await repeat.json(), { success: true, refunded: false });
const state = await read();
assert.equal(state.reservation.status, 'refunded');
assert.equal(
  state.reservation.hard_worker_observed_at,
  observed.reservation.hard_worker_observed_at
);
console.log(JSON.stringify({ userId, jobId, tailReceipts: responses.length, oneSettlement: true }));
