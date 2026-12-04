import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const [
  operatorFile,
  signingFile,
  origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev',
  mode,
] = process.argv.slice(2);
const operator = (await readFile(operatorFile, 'utf8')).trim();
const secret = (await readFile(signingFile, 'utf8')).trim();
const request = (path, headers, body) =>
  fetch(origin + path, { method: 'POST', headers, body, signal: AbortSignal.timeout(25_000) });

const forbidden = await request('/__preview/fence');
assert.equal(forbidden.status, 401);
const fence = await request('/__preview/fence', { authorization: 'Bearer ' + operator });
assert.equal(fence.status, 200);
const { fenced, epoch } = await fence.json();
assert.equal(fenced, true);

const applicationPurchase = mode === '--application-purchase';
const purchase = mode === '--purchase' || applicationPurchase;
const userId = purchase ? randomUUID() : undefined;
if (purchase) {
  const initialized = await request(
    '/__preview/credit-authority',
    { authorization: 'Bearer ' + operator, 'content-type': 'application/json' },
    JSON.stringify({ method: 'importBalances', args: [userId, 0, 0] })
  );
  assert.equal(initialized.status, 200);
  await initialized.body?.cancel();
}
const now = Math.floor(Date.now() / 1000);
const event = {
  id: 'evt_preview_' + randomUUID(),
  object: 'event',
  type: 'checkout.session.completed',
  created: now,
  livemode: false,
  data: {
    object: {
      id: 'cs_test_preview_' + randomUUID(),
      payment_status: 'paid',
      ...(purchase && {
        mode: 'payment',
        payment_intent: 'pi_preview_' + randomUUID(),
        metadata: applicationPurchase
          ? { preview_purchase: 'application', user_id: userId, credits: '6' }
          : { preview_purchase: 'true', user_id: userId },
      }),
    },
  },
};
const payload = JSON.stringify(event);
const digest = createHmac('sha256', secret)
  .update(now + '.' + payload)
  .digest('hex');
const signature = 't=' + now + ',v1=' + digest;
const send = body =>
  request(
    '/api/webhooks/stripe',
    { 'stripe-signature': signature, 'content-type': 'application/json' },
    body
  );

const altered = await send(payload.replace(event.id, event.id + '_altered'));
assert.equal(altered.status, 400);
const deliveries = await Promise.all(Array.from({ length: 8 }, () => send(payload)));
for (const delivery of deliveries) {
  assert.equal(delivery.status, 200, await delivery.clone().text());
  assert.deepEqual(await delivery.json(), { received: true, queued: true });
}
if (mode === '--replay' || purchase) {
  const replay = (interrupt, bearer = operator) =>
    request(
      '/__preview/replay-webhook',
      { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
      JSON.stringify({ eventId: event.id, interrupt })
    );
  assert.equal((await replay(false, '')).status, 401);
  const interrupted = await replay(true);
  assert.equal(interrupted.status, 409);
  assert.match(
    (await interrupted.json()).error,
    purchase && !applicationPurchase
      ? /after preview credit grant before saving receipt/
      : /after saving preview destination receipt/
  );
  if (purchase) {
    console.log(
      JSON.stringify({ eventId: event.id, userId, paymentIntent: event.data.object.payment_intent })
    );
  }
  assert.equal(await (await replay(false)).json(), null);

  await delay(61000);
  const resumed = await replay(false);
  assert.equal(resumed.status, 200);
  assert.deepEqual(await resumed.json(), { eventId: event.id, receivedEpoch: epoch });
  assert.equal(await (await replay(false)).json(), null);
}
console.log(
  JSON.stringify({
    event,
    epoch,
    deliveries: deliveries.length,
    rejectedAlteredBody: true,
    ...((mode === '--replay' || purchase) && { replayedAfterInterruption: true }),
  })
);
