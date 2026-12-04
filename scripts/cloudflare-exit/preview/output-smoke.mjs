import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const operatorToken = (await readFile(process.argv[2], 'utf8')).trim();
const password = 'PreviewOnly2026!';
const request = (path, body, token, headers = {}) =>
  fetch(origin + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: 'Bearer ' + token }),
      ...headers,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });

async function signIn(email) {
  const response = await request('/__preview/supabase/auth/v1/token?grant_type=password', {
    email,
    password,
  });
  assert.equal(response.status, 200);
  return response.json();
}

async function authority(method, ...args) {
  const response = await request('/__preview/credit-authority', { method, args }, operatorToken);
  const result = await response.json();
  assert.ok(response.ok, result?.error);
  return result;
}

const [owner, outsider] = await Promise.all([
  signIn('preview-output@example.test'),
  signIn('preview-alt@example.test'),
]);
async function nativeCookie(session) {
  const response = await request('/api/auth/bridge', {}, session.access_token, { origin });
  assert.equal(response.status, 204);
  return response.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ');
}
const [ownerCookie, outsiderCookie] = await Promise.all([
  nativeCookie(owner),
  nativeCookie(outsider),
]);
const nativeDownload = (cookie, body, requestOrigin = origin) =>
  request('/api/upscale/output', body, null, { cookie, origin: requestOrigin });
assert.equal((await nativeDownload(ownerCookie, {}, 'https://another.example.test')).status, 403);
assert.equal((await nativeDownload(ownerCookie, {})).status, 400);
const userId = owner.user.id;
const jobId = randomUUID();
const deliveryToken = randomUUID() + randomUUID();
const outputUrl = 'https://miu-supabase-exit-preview.replicate.delivery/synthetic.webp';

try {
  await authority('importBalances', userId, 0, 0);
} catch (error) {
  if (error.message !== 'Imported balances differ from the authoritative account') throw error;
}
await authority(
  'addPurchasedCredits',
  userId,
  1,
  'preview-output-smoke-' + jobId,
  'Preview fixture'
);
const input = {
  userId,
  jobId,
  fingerprint: 'b'.repeat(64),
  storagePath: userId + '/preview.webp',
  model: 'preview-model',
  tier: 'preview',
  resultContext: {
    response: { modelDisplayName: 'Fixture', mimeType: 'image/webp', usedTier: 'preview' },
    startedAt: Date.now(),
  },
  amount: 1,
  batchLimit: 30,
  deliveryToken,
  deliveryHash: createHash('sha256').update(deliveryToken).digest('hex'),
};
const admission = await authority('admitAsyncJob', input);
assert.equal(admission.outcome, 'admitted');
const attemptId = admission.reservation.attempt_id;
assert.equal(
  await authority('recordAsyncPrediction', userId, jobId, attemptId, 'preview_' + jobId),
  true
);
const claim = await authority('claimAsyncObservation', userId, jobId);
assert.equal(claim.claimed, true);
const staged = await authority(
  'applyAsyncObservation',
  userId,
  jobId,
  attemptId,
  claim.observation_token,
  {
    status: 'succeeded',
    outputUrl,
    outputMimeType: 'image/webp',
    providerCompletedAt: new Date().toISOString(),
  }
);
assert.equal(staged.transitioned, true);

const download = (session, token = deliveryToken) =>
  request(
    '/api/upscale/output',
    { reservationJobId: jobId, deliveryToken: token },
    session?.access_token
  );
const capability = { reservationJobId: jobId, deliveryToken };
const getNativeJob = cookie =>
  fetch(origin + '/api/upscale?jobId=' + jobId, {
    headers: { cookie },
    signal: AbortSignal.timeout(20_000),
  });
const nativeJob = await getNativeJob(ownerCookie);
assert.equal(nativeJob.status, 200);
assert.equal((await nativeJob.json()).jobId, jobId);
assert.equal((await getNativeJob(outsiderCookie)).status, 404);
const [anonymous, foreign, badCapability] = await Promise.all([
  download(),
  download(outsider),
  download(owner, 'wrong-token-for-the-preview-fixture-0000'),
]);
assert.equal(anonymous.status, 401);
assert.equal(foreign.status, 404);
assert.equal(badCapability.status, 404);
assert.equal((await nativeDownload(outsiderCookie, capability)).status, 404);

const expected = await readFile(
  new URL('../../../public/before-after/women-after.webp', import.meta.url)
);
for (const getOutput of [() => download(owner), () => nativeDownload(ownerCookie, capability)]) {
  const response = await getOutput();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/webp');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected);
}
await authority('flush');
const completed = await authority('admitAsyncJob', input);
assert.equal(completed.outcome, 'replay');
assert.equal(completed.reservation.status, 'completed');
assert.equal(completed.reservation.refund_transaction_id ?? null, null);
assert.deepEqual(completed.balance, admission.balance);
console.log(JSON.stringify({ userId, jobId, bytes: expected.byteLength, deliveries: 2 }));
