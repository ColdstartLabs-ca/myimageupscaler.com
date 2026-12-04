// Proves Cloudflare delivers a real hard-failure Tail trace from the preview Worker
// to miu-supabase-exit-preview-tail, which reaches /api/cron/upscale-tail-refund.
// Usage: node tail-runtime-smoke.mjs <operator-token-file>
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const post = (path, body, headers = {}) =>
  fetch(origin + path, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + operator,
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
async function authority(method, ...args) {
  const response = await post('/__preview/credit-authority', { method, args });
  const result = await response.json();
  if (response.ok) return result;
  throw new Error(method + ' failed: ' + result?.error);
}

const userId = randomUUID();
const jobId = randomUUID();
const deliveryToken = randomUUID();
await authority('importBalances', userId, 1, 0);
const failed = await post(
  '/api/upscale',
  {
    userId,
    fingerprint: 'b'.repeat(64),
    storagePath: userId + '/tail-runtime.webp',
    model: 'real-esrgan',
    tier: 'quick',
    resultContext: { fixture: true },
    amount: 1,
    batchLimit: 1,
    deliveryToken,
    deliveryHash: createHash('sha256').update(deliveryToken).digest('hex'),
  },
  { 'x-preview-hard-fail': '1', 'x-upscale-job-id': jobId }
);
assert.equal(failed.status, 500, 'expected a hard Worker exception');
const rayId = failed.headers.get('cf-ray');

let job;
for (let i = 0; i < 30; i += 1) {
  job = await authority('readAsyncJob', userId, jobId);
  if (job.reservation.hard_worker_outcome) break;
  await sleep(2_000);
}
assert.equal(job.reservation.hard_worker_outcome, 'tail_observed_exception');
assert.equal(job.reservation.status, 'processing');
assert.equal(job.balance.total, 0);
console.log(
  JSON.stringify({ userId, jobId, rayId, observedAt: job.reservation.hard_worker_observed_at })
);
