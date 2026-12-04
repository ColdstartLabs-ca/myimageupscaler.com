import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const [operatorPath, secretPath] = process.argv.slice(2);
const operator = (await readFile(operatorPath, 'utf8')).trim();
const secret = (await readFile(secretPath, 'utf8')).trim();
const administrator = { authorization: 'Bearer ' + operator };
const post = (path, body, headers = {}) =>
  fetch(origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
    signal: AbortSignal.timeout(25_000),
  });

const fence = await post('/__preview/fence', undefined, administrator);
assert.equal(fence.status, 200);
const { epoch } = await fence.json();

const credit = async (method, ...args) => {
  const response = await post(
    '/__preview/credit-authority',
    JSON.stringify({ method, args }),
    administrator
  );
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
};
const packOwner = '26143a65-a908-44f2-a40d-7fa5187402fa';
const planOwner = '4692092d-9d46-49d5-b784-f26fbef2a759';
await credit('importBalances', packOwner, 10, 0);
await credit('addPurchasedCredits', packOwner, 50, 'pi_pi_preview_refund_v2', 'Synthetic pack');
await credit('consumeCredits', packOwner, 25, 'bf802d52-184c-48e0-aeee-e648cf22daf2');
await credit('importBalances', planOwner, 0, 12);
await credit(
  'addSubscriptionCredits',
  planOwner,
  40,
  'invoice_in_preview_refund_v2',
  'Synthetic plan'
);
await credit('consumeCredits', planOwner, 7, '63fe52a4-c053-4e20-bcb1-e7603a25a2de');
await credit('flush');

async function deliver(type, object) {
  const id = 'evt_preview_' + randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify({
    id,
    type,
    object: 'event',
    created: now,
    livemode: false,
    data: { object: { ...object, metadata: { preview_refund: 'application' } } },
  });
  const signature = createHmac('sha256', secret)
    .update(now + '.' + payload)
    .digest('hex');
  const signed = { 'stripe-signature': `t=${now},v1=${signature}` };
  const queued = await post('/api/webhooks/stripe', payload, signed);
  assert.equal(queued.status, 200, await queued.clone().text());
  assert.deepEqual(await queued.json(), { received: true, queued: true });
  const replay = await post(
    '/__preview/replay-webhook',
    JSON.stringify({ eventId: id, interrupt: false }),
    administrator
  );
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.deepEqual(await replay.json(), { eventId: id, receivedEpoch: epoch });
  return id;
}

const charge = {
  id: 'ch_preview_refund_v2',
  object: 'charge',
  customer: 'cus_preview_refund_v2',
  payment_intent: 'pi_preview_refund_v2',
  amount: 499,
  amount_refunded: 499,
  currency: 'usd',
};
const invoice = {
  id: 'in_preview_refund_v2',
  object: 'invoice',
  customer: 'cus_preview_invoice_refund_v2',
  amount_paid: 900,
  currency: 'usd',
};
const events = await Promise.all([
  deliver('charge.refunded', charge),
  deliver('charge.refunded', charge),
  deliver('invoice.payment_refunded', invoice),
  deliver('invoice.payment_refunded', invoice),
]);
console.log(JSON.stringify({ events }));
