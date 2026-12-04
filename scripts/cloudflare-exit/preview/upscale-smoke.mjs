import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { identities } from './oauth-fixture.mjs';
import { stripeWriterEvent } from './stripe-writer-fixture.mjs';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const jobId = process.argv[3] ?? randomUUID();
const rehearseFence = process.argv[4] === '--fence';
const cronSecret = rehearseFence ? (await readFile(process.argv[6], 'utf8')).trim() : null;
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

const galleryWrite = async () => {
  const body = new FormData();
  body.set('file', new File([expected], 'cutover-' + jobId + '.webp', { type: 'image/webp' }));
  return fetch(origin + '/api/gallery', {
    method: 'POST',
    headers: { origin, cookie, authorization: 'Bearer ' + operator, ...scope },
    body,
    signal: AbortSignal.timeout(20_000),
  });
};

async function duringBrowserFence(exercise) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.addCookies(
      cookie.split('; ').map(pair => {
        const index = pair.indexOf('=');
        return { name: pair.slice(0, index), value: pair.slice(index + 1), url: origin };
      })
    );
    const tabs = await Promise.all([context.newPage(), context.newPage()]);
    await Promise.all(
      tabs.map(async tab => {
        const response = await tab.goto(origin + '/pt/dashboard', {
          waitUntil: 'domcontentloaded',
        });
        assert.equal(response.status(), 200);
        assert.equal(new URL(tab.url()).pathname, '/pt/dashboard');
      })
    );
    const oauth = await browser.newContext();
    const start = await oauth.request.post(origin + '/api/auth/sign-in/social', {
      headers: { origin },
      data: { provider: 'google', returnTo: '/dashboard' },
    });
    assert.equal(start.status(), 200);
    const { url } = await start.json();
    const authorization = new URL(url).searchParams;
    assert.ok(authorization.get('state'));
    const params = new URLSearchParams({
      state: authorization.get('state'),
      code: 'fixture-allow.' + authorization.get('code_challenge') + '.',
    });

    return await exercise(async () => {
      await Promise.all([
        ...tabs.map(async tab => {
          const account = await tab.evaluate(async () => {
            const response = await fetch('/api/me');
            return { status: response.status, userId: (await response.json()).userId };
          });
          assert.deepEqual(account, { status: 200, userId });
          assert.equal(new URL(tab.url()).pathname, '/pt/dashboard');
        }),
        (async () => {
          const response = await oauth.request.get(origin + '/api/auth/callback/google?' + params, {
            maxRedirects: 0,
          });
          assert.equal(response.status(), 302);
          assert.equal(response.headers().location, origin + '/dashboard');
          const account = await oauth.request.get(origin + '/api/me');
          assert.equal(account.status(), 200);
          assert.equal((await account.json()).userId, identities.google.id);
        })(),
      ]);
    });
  } finally {
    await browser.close();
  }
}

let tailJobId;
let checkoutSessionId;
let fenceMs;
let heldEvent;
if (scopeId) {
  const primed = await control('prime');
  assert.equal(primed.epoch, 1);
  assert.equal(primed.authority, 'supabase');
  const signingSecret = (await readFile(process.argv[5], 'utf8')).trim();
  const tailOwner = randomUUID();
  tailJobId = randomUUID();
  const rayId = 'synthetic-' + randomUUID();
  const deliveryToken = randomUUID();
  await authority('importBalances', tailOwner, 1, 0);
  const tailJob = await authority('admitAsyncJob', {
    userId: tailOwner,
    jobId: tailJobId,
    workerRay: rayId,
    fingerprint: 'a'.repeat(64),
    storagePath: tailOwner + '/tail-fixture.webp',
    model: 'real-esrgan',
    tier: 'quick',
    resultContext: { fixture: true },
    amount: 1,
    batchLimit: 1,
    deliveryToken,
    deliveryHash: createHash('sha256').update(deliveryToken).digest('hex'),
  });
  assert.equal(tailJob.outcome, 'admitted');
  const tailTrace = {
    scriptName: 'miu-supabase-exit-preview',
    outcome: 'exceededCpu',
    eventTimestamp: Date.now(),
    event: {
      request: {
        method: 'POST',
        url: origin + '/api/upscale',
        headers: { 'cf-ray': rayId, 'x-upscale-job-id': tailJobId },
      },
    },
  };
  assert.equal((await request('/__preview/upscale-tail', null, tailTrace)).status, 401);
  const tail = () => request('/__preview/upscale-tail', operator, tailTrace);
  const checkoutOwner = await signIn('preview-admin@example.test');
  const checkoutBridge = await request(
    '/api/auth/bridge',
    checkoutOwner.access_token,
    {},
    { origin }
  );
  assert.equal(checkoutBridge.status, 204);
  const checkoutCookie = checkoutBridge.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ');
  const checkout = () =>
    request(
      '/api/checkout',
      null,
      {
        priceId: 'price_preview_credit_pack_small',
        metadata: {
          funnel_schema_version: '1',
          funnel_attempt_id: 'fa_preview_' + jobId,
          entry_surface: 'purchase_modal',
          checkout_trigger: 'purchase_modal',
        },
      },
      { origin, cookie: checkoutCookie }
    );
  // The scoped checkout runs behind the application-wide write gate.
  const scopedCheckout = () =>
    request(
      '/api/checkout',
      operator,
      {
        priceId: 'price_preview_credit_pack_small',
        metadata: {
          funnel_schema_version: '1',
          funnel_attempt_id: 'fa_preview_scoped_' + jobId,
          entry_surface: 'purchase_modal',
          checkout_trigger: 'purchase_modal',
        },
      },
      { origin, cookie: checkoutCookie, ...scope }
    );
  const created = Math.floor(Date.now() / 1000);
  heldEvent = stripeWriterEvent(scopeId, created, true);
  const signature = createHmac('sha256', signingSecret)
    .update(created + '.' + JSON.stringify(heldEvent))
    .digest('hex');

  fenceMs = await duringBrowserFence(async checkSessions => {
    const beganAt = performance.now();
    await control('fence');
    const [blocked, payment, active, account, gallery, blog, session, tailObserved, gated] =
      await Promise.all([
        submit(input, true, true),
        request('/api/webhooks/stripe', operator, heldEvent, {
          ...scope,
          'stripe-signature': 't=' + created + ',v1=' + signature,
        }),
        request('/api/upscale?active=1', null, null, { cookie }),
        request('/api/me', null, null, { cookie }),
        galleryWrite(),
        request('/blog'),
        checkout(),
        tail(),
        scopedCheckout(),
        checkSessions(),
      ]);
    assert.equal(gated.status, 503, await gated.clone().text());
    assert.equal(gated.headers.get('retry-after'), '3');
    assert.equal(blocked.response.status, 503, JSON.stringify(blocked.body));
    assert.equal(blocked.response.headers.get('retry-after'), '3');
    assert.equal(payment.status, 200, await payment.clone().text());
    assert.deepEqual(await payment.json(), { received: true, queued: true });
    assert.equal(active.status, 200);
    assert.ok(!(await active.json()).jobs.some(job => job.jobId === jobId));
    assert.equal(account.status, 200);
    assert.equal(gallery.status, 503, await gallery.clone().text());
    assert.equal(gallery.headers.get('retry-after'), '3');
    assert.equal(blog.status, 200);
    assert.match(await blog.text(), /<title>[^<]*blog/i);
    const checkoutResult = await session.json();
    assert.equal(session.status, 200, JSON.stringify(checkoutResult));
    checkoutSessionId = checkoutResult.data.sessionId;
    assert.match(checkoutSessionId, /^cs_test_preview_checkout_[a-f0-9]{32}$/);
    assert.equal(tailObserved.status, 200);
    assert.deepEqual(await tailObserved.json(), {
      deliveries: [{ status: 200, success: true, refunded: false }],
    });
    const pendingTail = await authority('readAsyncJob', tailOwner, tailJobId);
    assert.equal(pendingTail.reservation.hard_worker_outcome, 'tail_observed_exceededCpu');
    assert.equal(pendingTail.balance.total, 0);
    const state = await control('state');
    assert.equal(state.unsettled, 0);
    assert.equal(state.firstCloudflareWrite, undefined);
    const promoted = await control('promote');
    assert.equal(promoted.epoch, 2);
    assert.equal(promoted.authority, 'cloudflare');
    const elapsed = Math.round(performance.now() - beganAt);
    assert.ok(elapsed < 10_000, 'Application fence exceeded 10 seconds: ' + elapsed);
    return elapsed;
  });
  const promotedCheckouts = await Promise.all([scopedCheckout(), scopedCheckout()]);
  const promotedSessions = await Promise.all(promotedCheckouts.map(response => response.json()));
  assert.deepEqual(
    promotedCheckouts.map(response => response.status),
    [200, 200],
    JSON.stringify(promotedSessions)
  );
  assert.equal(promotedSessions[0].data.sessionId, promotedSessions[1].data.sessionId);
  const duplicateCheckout = await checkout();
  assert.equal(duplicateCheckout.status, 200);
  assert.equal((await duplicateCheckout.json()).data.sessionId, checkoutSessionId);
  const refunds = await Promise.all(
    Array.from({ length: 2 }, () =>
      authority(
        'applyAsyncObservation',
        tailOwner,
        tailJobId,
        tailJob.reservation.attempt_id,
        null,
        { status: 'failed', failureMessage: 'Synthetic settlement after Tail observation' }
      )
    )
  );
  assert.equal(refunds.filter(result => result.transitioned).length, 1);
  assert.ok(refunds.every(result => result.balance.total === 1));
  const finalTail = await authority('readAsyncJob', tailOwner, tailJobId);
  assert.equal(finalTail.reservation.status, 'refunded');
  assert.ok(finalTail.reservation.refund_transaction_id);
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
  // The application-wide gate records the first promoted write: the scoped checkout.
  assert.equal(state.firstCloudflareWrite.proof, 'POST /api/checkout 200');
  assert.equal(state.firstCloudflareWrite.epoch, 2);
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

  const save = await galleryWrite();
  assert.equal(save.status, 201, await save.clone().text());
  const { data: image } = await save.json();
  try {
    assert.equal(image.user_id, userId);
    const asset = await request(image.signed_url, null, null, { cookie });
    assert.equal(asset.status, 200);
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()), expected);
  } finally {
    const removed = await fetch(origin + '/api/gallery/' + image.id, {
      method: 'DELETE',
      headers: { origin, cookie, authorization: 'Bearer ' + operator, ...scope },
      signal: AbortSignal.timeout(20_000),
    });
    assert.equal(removed.status, 200, await removed.clone().text());
  }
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
    checkoutSessionId,
    tailJobId,
    heldEventId: heldEvent?.id,
  })
);
