import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const [operatorPath, cronSecretPath, mode = 'manual'] = process.argv.slice(2);
assert.ok(['manual', 'scheduled'].includes(mode));
const operator = (await readFile(operatorPath, 'utf8')).trim();
const cronSecret = (await readFile(cronSecretPath, 'utf8')).trim();
const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';

async function authority(method, ...args) {
  const response = await fetch(origin + '/__preview/credit-authority', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + operator },
    body: JSON.stringify({ method, args }),
    signal: AbortSignal.timeout(20_000),
  });
  const result = await response.json();
  assert.ok(response.ok, result?.error);
  return result;
}

const cron = token =>
  fetch(origin + '/api/cron/provider-health', {
    method: 'POST',
    headers: token === undefined ? {} : { 'x-cron-secret': token },
    signal: AbortSignal.timeout(30_000),
  });

async function admitJob() {
  const userId = randomUUID();
  const jobId = randomUUID();
  const deliveryToken = randomUUID() + randomUUID();
  await authority('importBalances', userId, 1, 0);
  const admitted = await authority('admitAsyncJob', {
    userId,
    jobId,
    fingerprint: 'c'.repeat(64),
    storagePath: userId + '/fixture.webp',
    model: 'real-esrgan',
    tier: 'quick',
    amount: 1,
    batchLimit: 2,
    deliveryToken,
    deliveryHash: createHash('sha256').update(deliveryToken).digest('hex'),
    resultContext: {
      response: { modelDisplayName: 'Fixture', mimeType: 'image/webp' },
      startedAt: Date.now(),
    },
  });
  assert.equal(admitted.outcome, 'admitted');
  const attemptId = admitted.reservation.attempt_id;
  assert.equal(
    await authority(
      'recordAsyncPrediction',
      userId,
      jobId,
      attemptId,
      'preview_prediction_' + jobId
    ),
    true
  );
  return { userId, jobId, attemptId };
}

const pending = await admitJob();
let expired;
if (mode === 'manual') {
  assert.equal((await cron(undefined)).status, 401);
  assert.equal((await cron('')).status, 401);
  assert.equal((await cron('incorrect-secret')).status, 401);
  expired = await admitJob();
  const observation = await authority('claimAsyncObservation', expired.userId, expired.jobId);
  assert.equal(observation.claimed, true);
  const staged = await authority(
    'applyAsyncObservation',
    expired.userId,
    expired.jobId,
    expired.attemptId,
    observation.observation_token,
    {
      status: 'succeeded',
      outputUrl: 'https://miu-supabase-exit-preview.replicate.delivery/synthetic.webp',
      outputMimeType: 'image/webp',
      providerCompletedAt: new Date().toISOString(),
      providerExpiresAt: new Date(Date.now() + 305_000).toISOString(),
    }
  );
  assert.equal(staged.reservation.status, 'processing');
  assert.equal(staged.reservation.provider_phase, 'succeeded');
  await authority('flush');
  await sleep(6_000);
  const responses = await Promise.all([cron(cronSecret), cron(cronSecret)]);
  for (const response of responses) {
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.success, true);
    assert.equal(body.asyncReconciliation.failedCount, 0);
  }
}

const stopAt = Date.now() + 960_000;
let result;
do {
  result = await authority('readAsyncJob', pending.userId, pending.jobId, null);
  if (result.reservation.provider_phase === 'succeeded') break;
  assert.equal(result.reservation.status, 'processing');
  await sleep(5_000);
} while (mode === 'scheduled' && Date.now() < stopAt);

assert.equal(result.reservation.provider_phase, 'succeeded');
assert.equal(result.reservation.status, 'processing');
assert.equal(result.reservation.refund_transaction_id ?? null, null);
assert.equal(result.balance.total, 0);

if (expired) {
  const refund = await authority('readAsyncJob', expired.userId, expired.jobId, null);
  assert.equal(refund.reservation.status, 'refunded');
  assert.equal(refund.reservation.failure_code, 'OUTPUT_EXPIRED');
  assert.equal(refund.balance.total, 1);
}

await authority('flush');
console.log(JSON.stringify({ mode, pending, expired }));
