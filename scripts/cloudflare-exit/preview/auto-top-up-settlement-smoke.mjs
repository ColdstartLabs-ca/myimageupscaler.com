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
const paid = {
  owner: '2cc4191e-ef0d-47ca-b927-1281ee286ae6',
  attempt: 'af659150-4181-454f-90da-a17a740a08d0',
};
const decline = {
  owner: '9ac4da2f-e299-4597-8ad4-571f6b5fc792',
  attempt: '30b68c59-dbfe-436d-aae7-789947d318a1',
};

for (const { owner } of [paid, decline]) {
  const response = await post(
    '/__preview/credit-authority',
    JSON.stringify({ method: 'importBalances', args: [owner, 0, 1] }),
    administrator
  );
  assert.equal(response.status, 200, await response.clone().text());
}

async function deliver({ owner, attempt }, failed) {
  const id = 'evt_preview_' + randomUUID();
  const variant = failed ? 'declined' : 'paid';
  const now = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify({
    id,
    type: failed ? 'payment_intent.payment_failed' : 'payment_intent.succeeded',
    object: 'event',
    created: now,
    livemode: false,
    data: {
      object: {
        id: 'pi_preview_top_up_' + variant,
        object: 'payment_intent',
        amount: 499,
        amount_received: failed ? 0 : 499,
        customer: 'cus_preview_top_up_' + variant,
        currency: 'usd',
        status: failed ? 'requires_payment_method' : 'succeeded',
        last_payment_error: failed ? { decline_code: 'insufficient_funds' } : null,
        metadata: {
          preview_refill: 'application',
          auto_top_up: 'true',
          auto_top_up_attempt_id: attempt,
          auto_top_up_user_id: owner,
          auto_top_up_pack_key: 'small',
        },
      },
    },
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

const events = await Promise.all([
  deliver(paid, false),
  deliver(paid, false),
  deliver(decline, true),
  deliver(decline, true),
]);
console.log(JSON.stringify({ events }));
