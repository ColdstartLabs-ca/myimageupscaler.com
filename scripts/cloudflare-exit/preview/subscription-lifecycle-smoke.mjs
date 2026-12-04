import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  lifecycleAccounts,
  lifecycleInvoice,
  lifecycleSubscription,
} from './subscription-lifecycle-fixture.mjs';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const [operatorFile, signingFile] = process.argv.slice(2);
const operator = (await readFile(operatorFile, 'utf8')).trim();
const signingSecret = (await readFile(signingFile, 'utf8')).trim();
const operatorHeaders = { authorization: 'Bearer ' + operator };
const post = (path, body, headers) =>
  fetch(origin + path, {
    method: 'POST',
    body,
    headers: { ...headers, 'content-type': 'application/json' },
    signal: AbortSignal.timeout(25_000),
  });

const fence = await post('/__preview/fence', undefined, operatorHeaders);
assert.equal(fence.status, 200);
const { epoch } = await fence.json();
for (const [variant, subscription, purchased] of [
  ['created', 0, 2],
  ['upgrade', 20, 5],
  ['failure', 25, 7],
]) {
  const seeded = await post(
    '/__preview/credit-authority',
    JSON.stringify({
      method: 'importBalances',
      args: [lifecycleAccounts[variant], subscription, purchased],
    }),
    operatorHeaders
  );
  assert.equal(seeded.status, 200, await seeded.clone().text());
}

async function deliver(type, object) {
  const eventId = 'evt_preview_' + randomUUID();
  const at = Math.floor(Date.now() / 1000);
  const event = JSON.stringify({
    id: eventId,
    type,
    object: 'event',
    created: at,
    livemode: false,
    data: { object },
  });
  const digest = createHmac('sha256', signingSecret)
    .update(at + '.' + event)
    .digest('hex');
  const queued = await post('/api/webhooks/stripe', event, {
    'stripe-signature': `t=${at},v1=${digest}`,
  });
  assert.equal(queued.status, 200, await queued.clone().text());
  assert.deepEqual(await queued.json(), { received: true, queued: true });
  const replay = await post(
    '/__preview/replay-webhook',
    JSON.stringify({ eventId, interrupt: false }),
    operatorHeaders
  );
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { eventId, receivedEpoch: epoch });
  return eventId;
}

const events = [];
events.push(await deliver('customer.subscription.created', lifecycleSubscription('created')));
events.push(await deliver('invoice.payment_succeeded', lifecycleInvoice('created')));
events.push(
  ...(await Promise.all([
    deliver('customer.subscription.updated', lifecycleSubscription('upgrade')),
    deliver('customer.subscription.updated', lifecycleSubscription('upgrade')),
    deliver('invoice.payment_succeeded', lifecycleInvoice('upgrade')),
  ]))
);
events.push(await deliver('invoice.payment_failed', lifecycleInvoice('failure', true)));
events.push(await deliver('invoice.payment_failed', lifecycleInvoice('failure')));
console.log(JSON.stringify(events));
