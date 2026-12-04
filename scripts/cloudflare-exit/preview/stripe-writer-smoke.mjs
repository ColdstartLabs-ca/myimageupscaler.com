import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { stripeWriterEvent } from './stripe-writer-fixture.mjs';

const [operatorFile, signingFile, cronFile, fault] = process.argv.slice(2);
const operator = (await readFile(operatorFile, 'utf8')).trim();
const ambiguous = fault === '--ambiguous';
const signingSecret = (await readFile(signingFile, 'utf8')).trim();
const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const id = randomUUID();
const authorized = { authorization: 'Bearer ' + operator };
const request = (path, payload, headers) =>
  fetch(origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });
const control = (action, headers = authorized) =>
  request('/__preview/stripe-writer', { id, action }, headers);
const created = Math.floor(Date.now() / 1000);
const event = stripeWriterEvent(id, created);
const held = stripeWriterEvent(id, created, true);
const send = (event, verified = true, headers = authorized) => {
  const digest = createHmac('sha256', signingSecret)
    .update(created + '.' + JSON.stringify(event))
    .digest('hex');
  return request('/api/webhooks/stripe', event, {
    ...headers,
    'x-miu-preview-stripe-writer': id,
    'stripe-signature': 't=' + created + ',v1=' + (verified ? digest : '0'.repeat(64)),
  });
};

assert.equal((await control('activate', {})).status, 401);
assert.equal((await send(event, true, {})).status, 401);
const activated = await control('activate');
assert.equal(activated.status, 200, await activated.clone().text());
const initial = await activated.json();
assert.equal(initial.authority, 'cloudflare');
assert.equal(initial.epoch, 2);
assert.equal(initial.fenced, false);
assert.equal(initial.firstCloudflareWrite, undefined);
assert.equal((await send(event, false)).status, 400);
const afterInvalid = await (await control('state')).json();
assert.equal(afterInvalid.firstCloudflareWrite, undefined);
assert.equal(afterInvalid.unsettled, 0);

if (ambiguous) {
  assert.equal(
    (await send(event, true, { ...authorized, 'x-miu-preview-ambiguous-write': '1' })).status,
    503
  );
}
const attempts = Array.from({ length: ambiguous ? 7 : 8 }, () => send(event));
const applied = [];
for (const response of await Promise.all(attempts)) {
  assert.equal(response.status, 200, await response.clone().text());
  applied.push(await response.json());
}
assert.equal(
  applied.filter(result => result.received && !result.skipped).length,
  ambiguous ? 0 : 1
);
assert.equal(applied.filter(result => result.skipped).length, 7);
const active = await (await control('state')).json();
assert.equal(active.unsettled, ambiguous ? 1 : 0);
if (ambiguous) {
  assert.equal(active.firstCloudflareWrite, undefined);
} else {
  assert.equal(active.firstCloudflareWrite.epoch, 2);
  assert.equal(active.firstCloudflareWrite.proof, 'Stripe receipt ' + event.id);
}

assert.equal((await control('fence')).status, 200);
const queued = await send(held);
assert.equal(queued.status, 200, await queued.clone().text());
assert.deepEqual(await queued.json(), { received: true, queued: true });
const decision = await (await control('rollback')).json();
assert.equal(decision.action, 'recover_forward');
assert.deepEqual(decision.firstCloudflareWrite, active.firstCloudflareWrite);
if (cronFile) {
  const cronSecret = (await readFile(cronFile, 'utf8')).trim();
  const recover = (secret = cronSecret) =>
    request(
      '/api/cron/recover-webhooks?inboxEventId=' + held.id,
      {},
      {
        ...authorized,
        'x-miu-preview-stripe-writer': id,
        'x-cron-secret': secret,
      }
    );
  assert.equal((await recover('invalid')).status, 401);
  assert.deepEqual(await (await recover()).json(), { success: true, deferred: true });
  let firstWrite = active.firstCloudflareWrite;
  if (ambiguous) {
    assert.equal(decision.unsettled, 1);
    assert.equal((await control('resume')).status, 409);
    const reconciliation = await control('resolve');
    assert.equal(reconciliation.status, 200, await reconciliation.clone().text());
    const settled = await reconciliation.json();
    assert.equal(settled.fenced, true);
    assert.equal(settled.unsettled, 0);
    assert.equal(settled.firstCloudflareWrite.proof, 'Stripe receipt ' + event.id);
    firstWrite = settled.firstCloudflareWrite;
    assert.deepEqual(await (await control('resolve')).json(), settled);
  }
  const resumed = await control('resume');
  assert.equal(resumed.status, 200, await resumed.clone().text());
  const next = await resumed.json();
  assert.equal(next.authority, 'cloudflare');
  assert.equal(next.epoch, 3);
  assert.deepEqual(next.firstCloudflareWrite, firstWrite);
  const result = await recover();
  assert.equal(result.status, 200, await result.clone().text());
  const replay = await result.json();
  assert.equal(replay.replayed, 1);
  assert.equal(replay.inboxFailures, 0);
  const retry = await (await recover()).json();
  assert.equal(retry.replayed, 0);
  const recovered = await (await control('state')).json();
  assert.equal(recovered.unsettled, 0);
  assert.deepEqual(recovered.firstCloudflareWrite, firstWrite);
}
console.log(
  JSON.stringify({
    id,
    applied: 1,
    ambiguous,
    duplicates: 7,
    queued: 1,
    replayed: Number(Boolean(cronFile)),
    rollback: decision.action,
  })
);
