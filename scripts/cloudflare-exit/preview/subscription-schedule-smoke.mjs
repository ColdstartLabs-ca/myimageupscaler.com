import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const [operatorFile, signingFile] = process.argv.slice(2);
const operator = (await readFile(operatorFile, 'utf8')).trim();
const signingSecret = (await readFile(signingFile, 'utf8')).trim();
const owner = '2954c9f9-a19d-4752-ba0a-c8ce2e4e186c';
const customer = 'cus_preview_schedule_complete';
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
const seeded = await post(
  '/__preview/credit-authority',
  JSON.stringify({ method: 'importBalances', args: [owner, 20, 5] }),
  operatorHeaders
);
assert.equal(seeded.status, 200, await seeded.clone().text());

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

function schedule(start) {
  return {
    id: 'sub_sched_preview_complete',
    object: 'subscription_schedule',
    status: 'completed',
    customer,
    subscription: null,
    released_subscription: 'sub_preview_schedule_complete',
    metadata: { preview_subscription: 'schedule' },
    phases: [{ start_date: start, items: [{ price: 'price_preview_hobby_monthly' }] }],
  };
}
const type = 'subscription_schedule.completed';
const stale = await deliver(type, schedule(1796371140));
const completed = await Promise.all([
  deliver(type, schedule(1796371200)),
  deliver(type, schedule(1796371200)),
]);
console.log(JSON.stringify({ stale, completed }));
