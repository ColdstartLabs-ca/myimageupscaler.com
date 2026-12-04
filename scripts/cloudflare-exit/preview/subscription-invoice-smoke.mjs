import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  invoiceCapped,
  invoicePayment,
  invoiceRenewal,
  makePreviewInvoice,
  subscriptionInvoiceOwner,
} from './invoice-fixture.mjs';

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
const seeded = await post(
  '/__preview/credit-authority',
  JSON.stringify({ method: 'importBalances', args: [subscriptionInvoiceOwner, 5990, 5] }),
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

const results = await Promise.all([
  deliver('invoice.payment_succeeded', makePreviewInvoice(invoiceRenewal)),
  deliver('invoice_payment.paid', {
    id: invoicePayment,
    object: 'invoice_payment',
    invoice: invoiceRenewal,
    status: 'paid',
    currency: 'usd',
    amount_paid: 4900,
  }),
]);
results.push(await deliver('invoice.paid', makePreviewInvoice(invoiceCapped)));
console.log(JSON.stringify(results));
