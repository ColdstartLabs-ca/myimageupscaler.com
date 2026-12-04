import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const [operatorPath, secretPath, paidSession, paidConsent, expiredSession, expiredConsent] =
  process.argv.slice(2);
assert.ok(
  expiredConsent,
  'Expected the operator and signing files, plus both session/consent pairs'
);
const operator = (await readFile(operatorPath, 'utf8')).trim();
const secret = (await readFile(secretPath, 'utf8')).trim();
const owner = '63333333-3333-4333-8333-333333333333';
const administrator = { authorization: 'Bearer ' + operator };
const post = (path, body, headers = {}) =>
  fetch(origin + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body,
    signal: AbortSignal.timeout(25_000),
  });

const fenced = await post('/__preview/fence', undefined, administrator);
assert.equal(fenced.status, 200);
const { epoch } = await fenced.json();
const login = await post(
  '/__preview/supabase/auth/v1/token?grant_type=password',
  JSON.stringify({ email: 'preview-admin@example.test', password: 'PreviewOnly2026!' })
);
assert.equal(login.status, 200);
const { access_token: token } = await login.json();
const bridge = await post('/api/auth/bridge', undefined, { authorization: 'Bearer ' + token });
assert.equal(bridge.status, 204);
const cookie = bridge.headers.getSetCookie()[0].split(';')[0];
const read = path =>
  fetch(origin + path, { headers: { cookie }, signal: AbortSignal.timeout(20_000) });

const initialize = await post(
  '/__preview/credit-authority',
  JSON.stringify({ method: 'importBalances', args: [owner, 0, 0] }),
  administrator
);
if (initialize.status !== 200) {
  assert.equal(initialize.status, 409);
  assert.match((await initialize.json()).error, /Imported balances differ/);
}

async function purchasedBalance() {
  const result = await read('/api/me');
  assert.equal(result.status, 200, await result.clone().text());
  const { profile, userId } = await result.json();
  assert.equal(userId, owner);
  return profile.purchased_credits_balance;
}

const before = await purchasedBalance();

async function deliver(session, consent, paid) {
  const eventId = 'evt_preview_' + randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify({
    id: eventId,
    type: paid ? 'checkout.session.completed' : 'checkout.session.expired',
    object: 'event',
    created: now,
    livemode: false,
    data: {
      object: {
        id: session,
        object: 'checkout.session',
        mode: 'payment',
        created: now,
        expires_at: now + 1800,
        payment_status: paid ? 'paid' : 'unpaid',
        payment_intent: paid ? 'pi_preview_checkout_' + consent : null,
        customer: 'cus_preview_checkout_admin',
        currency: 'usd',
        amount_total: 499,
        metadata: {
          user_id: owner,
          preview_purchase: 'application_top_up',
          type: 'pack',
          pack_key: 'small',
          price_id: 'price_preview_credit_pack_small',
          auto_top_up_consent_version: consent,
        },
      },
    },
  });
  const signature = createHmac('sha256', secret)
    .update(now + '.' + payload)
    .digest('hex');
  const send = body =>
    post('/api/webhooks/stripe', body, { 'stripe-signature': `t=${now},v1=${signature}` });
  assert.equal((await send(payload.replace(eventId, eventId + '_altered'))).status, 400);
  const queued = await Promise.all(Array.from({ length: 3 }, () => send(payload)));
  for (const delivery of queued) {
    assert.equal(delivery.status, 200, await delivery.clone().text());
    assert.deepEqual(await delivery.json(), { received: true, queued: true });
  }
  const replay = () =>
    post('/__preview/replay-webhook', JSON.stringify({ eventId, interrupt: false }), administrator);
  const result = await replay();
  assert.equal(result.status, 200, await result.clone().text());
  assert.deepEqual(await result.json(), { eventId, receivedEpoch: epoch });
  assert.equal(await (await replay()).json(), null);
  return eventId;
}

const paidEvent = await deliver(paidSession, paidConsent, true);
assert.equal(await purchasedBalance(), before + 50);
const repeatEvent = await deliver(paidSession, paidConsent, true);
const expiredEvent = await deliver(expiredSession, expiredConsent, false);
assert.equal(await purchasedBalance(), before + 50);
const settings = await read('/api/auto-top-up/settings');
assert.equal(settings.status, 200);
const { data, repeatPackKey } = await settings.json();
assert.equal(data.enabled, true);
assert.equal(data.pending_enabled, false);
assert.equal(data.threshold_credits, 3);
assert.equal(data.pack_key, 'small');
assert.equal(repeatPackKey, 'small');
console.log(
  JSON.stringify({
    paidEvent,
    repeatEvent,
    expiredEvent,
    paidSession,
    expiredSession,
    creditsAdded: 50,
  })
);
