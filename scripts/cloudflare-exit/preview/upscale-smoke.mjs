import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const jobId = process.argv[3] ?? randomUUID();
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

async function submit(payload, native = false) {
  const response = await request(
    '/api/upscale',
    native ? null : auth,
    payload,
    native ? { origin, cookie } : {}
  );
  const body = await response.json();
  return { response, body };
}

const starts = await Promise.all([submit(input), submit(input, true)]);
for (const start of starts) {
  assert.ok([200, 202].includes(start.response.status), JSON.stringify(start.body.error));
  assert.equal(start.body.jobId, jobId);
}
assert.equal(
  (await submit({ ...input, config: { ...input.config, scale: 4 } })).response.status,
  409
);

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
console.log(JSON.stringify({ userId, jobId, bytes: expected.byteLength, creditsUsed: 1 }));
