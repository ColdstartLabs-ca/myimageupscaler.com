import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripeWriterEvent } from './stripe-writer-fixture.mjs';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const jobId = process.argv[3] ?? randomUUID();
const rehearseFence = process.argv[4] === '--fence';
const scopeId = rehearseFence ? randomUUID() : null;
const scope = scopeId ? { 'x-miu-preview-stripe-writer': scopeId } : {};
const control = async action => {
  const response = await request('/__preview/stripe-writer', operator, { id: scopeId, action });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
};
const request = (path, token, body, headers = {}) =>
  fetch(origin + path, {
    headers: {
      ...(token && { authorization: 'Bearer ' + token }),
      ...(body && { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  });
const signIn = async email => {
  const response = await request('/__preview/supabase/auth/v1/token?grant_type=password', null, {
    email,
    password: 'PreviewOnly2026!',
  });
  assert.equal(response.status, 200);
  return response.json();
};

async function authority(method, ...args) {
  const response = await request('/__preview/credit-authority', operator, { method, args });
  const result = await response.json();
  if (response.ok) return result;
  throw new Error(method + ' failed: ' + result.error);
}

const [owner, outsider] = await Promise.all([
  signIn('preview-output@example.test'),
  signIn('preview-alt@example.test'),
]);
const auth = owner.access_token;
const bridge = await request('/api/auth/bridge', auth, {}, { origin });
assert.equal(bridge.status, 204);
const cookie = bridge.headers
  .getSetCookie()
  .map(value => value.split(';')[0])
  .join('; ');
const userId = owner.user.id;
const input = {
  jobId,
  storagePath: userId + '/' + jobId + '.webp',
  mimeType: 'image/webp',
  config: { qualityTier: 'quick', scale: 2 },
};
assert.equal(
  (
    await request('/api/upscale', null, input, {
      origin: 'https://another.example.test',
      cookie,
    })
  ).status,
  403
);

try {
  await authority('importBalances', userId, 0, 0);
} catch (error) {
  if (!error.message.endsWith('Imported balances differ from the authoritative account'))
    throw error;
}
await authority(
  'addPurchasedCredits',
  userId,
  1,
  'preview-route-upscale-' + jobId,
  'Preview fixture'
);
await authority('flush');

const expected = await readFile(
  new URL('../../../public/before-after/women-after.webp', import.meta.url)
);
const grant = await request(
  '/api/upscale/upload',
  null,
  {
    jobId,
    filename: 'fixture.webp',
    mimeType: input.mimeType,
    sizeBytes: expected.byteLength,
  },
  { origin, cookie }
);
assert.equal(grant.status, 200);
const { storagePath, uploadUrl } = await grant.json();
assert.equal(storagePath, input.storagePath);
assert.equal(new URL(uploadUrl).origin, origin);
const put = mimeType =>
  fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': mimeType, 'if-none-match': '*' },
    body: expected,
    signal: AbortSignal.timeout(20_000),
  });
assert.equal((await put('image/png')).status, 403);
assert.equal((await put(input.mimeType)).status, 204);
assert.equal((await put(input.mimeType)).status, 412);

async function submit(payload, native = false, rehearsed = false) {
  const response = await request(
    '/api/upscale',
    rehearsed ? operator : native ? null : auth,
    payload,
    native ? { origin, cookie, ...(rehearsed && scope) } : {}
  );
  const body = await response.json();
  return { response, body };
}

let fenceMs;
let heldEvent;
if (scopeId) {
  assert.equal((await control('activate')).epoch, 2);
  const signingSecret = (await readFile(process.argv[5], 'utf8')).trim();
  const created = Math.floor(Date.now() / 1000);
  heldEvent = stripeWriterEvent(scopeId, created, true);
  const signature = createHmac('sha256', signingSecret)
    .update(created + '.' + JSON.stringify(heldEvent))
    .digest('hex');

  const beganAt = performance.now();
  await control('fence');
  try {
    const [blocked, payment, active, account] = await Promise.all([
      submit(input, true, true),
      request('/api/webhooks/stripe', operator, heldEvent, {
        ...scope,
        'stripe-signature': 't=' + created + ',v1=' + signature,
      }),
      request('/api/upscale?active=1', null, null, { cookie }),
      request('/api/me', null, null, { cookie }),
    ]);
    assert.equal(blocked.response.status, 503, JSON.stringify(blocked.body));
    assert.equal(blocked.response.headers.get('retry-after'), '3');
    assert.equal(payment.status, 200, await payment.clone().text());
    assert.deepEqual(await payment.json(), { received: true, queued: true });
    assert.equal(active.status, 200);
    assert.ok(!(await active.json()).jobs.some(job => job.jobId === jobId));
    assert.equal(account.status, 200);
    const state = await control('state');
    assert.equal(state.unsettled, 0);
    assert.equal(state.firstCloudflareWrite, undefined);
  } finally {
    assert.equal((await control('resume')).epoch, 3);
  }
  fenceMs = Math.round(performance.now() - beganAt);
  assert.ok(fenceMs < 10_000, 'Upscale fence exceeded 10 seconds: ' + fenceMs);
}

const starts = await Promise.all(
  rehearseFence
    ? [submit(input, true, true), submit(input, true, true)]
    : [submit(input), submit(input, true)]
);
for (const start of starts) {
  assert.ok([200, 202].includes(start.response.status), JSON.stringify(start.body.error));
  assert.equal(start.body.jobId, jobId);
}
assert.equal(
  (await submit({ ...input, config: { ...input.config, scale: 4 } })).response.status,
  409
);

if (scopeId) {
  const state = await control('state');
  assert.equal(state.unsettled, 0);
  assert.equal(state.firstCloudflareWrite.proof, 'Upscale admission ' + jobId);
  assert.equal(state.firstCloudflareWrite.epoch, 3);
  const cronSecret = (await readFile(process.argv[6], 'utf8')).trim();
  const replay = async expectedCount => {
    const response = await request(
      '/api/cron/recover-webhooks?inboxEventId=' + heldEvent.id,
      operator,
      {},
      {
        ...scope,
        'x-cron-secret': cronSecret,
      }
    );
    assert.equal(response.status, 200, await response.clone().text());
    const result = await response.json();
    assert.equal(result.replayed, expectedCount, JSON.stringify(result));
    assert.equal(result.inboxFailures, 0);
  };
  await replay(1);
  await replay(0);
}

const statusPath = '/api/upscale?jobId=' + jobId;
assert.equal((await request(statusPath, outsider.access_token)).status, 404);

let ready;
for (let i = 0; i < 8; i += 1) {
  const response = await request(statusPath, null, null, { cookie });
  const body = await response.json();
  if (response.status === 200) {
    ready = body;
    break;
  }
  assert.equal(response.status, 202, JSON.stringify(body.error));
  await sleep(2_000);
}
assert.ok(ready);
assert.equal(ready.jobId, jobId);
assert.ok(['ready', 'completed'].includes(ready.status));
assert.equal(ready.processing.creditsUsed, 1);

const downloaded = await request(
  '/api/upscale/output',
  null,
  { reservationJobId: jobId, deliveryToken: ready.processing.deliveryToken },
  { origin, cookie }
);
assert.equal(downloaded.status, 200);
assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), expected);
await authority('flush');
const latest = await request(statusPath, auth);
assert.equal(latest.status, 200);
assert.equal((await latest.json()).status, 'completed');

const originals = await request('/api/upscale?active=1', auth);
assert.equal(originals.status, 200);
const jobs = await originals.json();
assert.equal(jobs.jobs.find(job => job.jobId === jobId)?.status, 'completed');
assert.ok(!JSON.stringify(jobs).includes(ready.processing.deliveryToken));
const outsiderJobs = await request('/api/upscale?active=1', outsider.access_token);
assert.equal(outsiderJobs.status, 200);
assert.ok(!(await outsiderJobs.json()).jobs.some(job => job.jobId === jobId));
const observationPath = '/api/upscale/failure-observation';
const observation = { status: 503, rayId: 'preview-' + jobId, qualityTier: 'quick', scale: 2 };
const foreignObservation = await request(observationPath, null, observation, {
  origin: 'https://another.example.test',
  cookie,
});
assert.equal(foreignObservation.status, 403);
const ownObservation = await request(observationPath, null, observation, { origin, cookie });
assert.equal(ownObservation.status, 202);
assert.deepEqual(await ownObservation.json(), { success: true });
console.log(
  JSON.stringify({
    userId,
    jobId,
    bytes: expected.byteLength,
    creditsUsed: 1,
    scopeId,
    fenceMs,
    heldEventId: heldEvent?.id,
  })
);
