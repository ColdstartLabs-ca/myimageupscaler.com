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

const discountPurchase = mode === '--discount-purchase';
const lifecyclePurchase = mode === '--lifecycle-purchase';
const banditPurchase = mode === '--bandit-purchase';
const applicationPurchase =
  mode === '--application-purchase' || discountPurchase || lifecyclePurchase || banditPurchase;
const purchase = mode === '--purchase' || applicationPurchase;
const userId = discountPurchase
  ? '65333333-3333-4333-8333-333333333333'
  : lifecyclePurchase
    ? '67333333-3333-4333-8333-333333333333'
    : purchase
      ? randomUUID()
      : undefined;
if (purchase) {
  const initialized = await request(
    '/__preview/credit-authority',
    { authorization: 'Bearer ' + operator, 'content-type': 'application/json' },
    JSON.stringify({ method: 'importBalances', args: [userId, 0, 0] })
  );
  assert.equal(initialized.status, 200);
  await initialized.body?.cancel();
}
if (discountPurchase) {
  async function cookieFor(email) {
    const login = await request(
      '/__preview/supabase/auth/v1/token?grant_type=password',
      { 'content-type': 'application/json' },
      JSON.stringify({ email, password: 'PreviewOnly2026!' })
    );
    assert.equal(login.status, 200);
    const { access_token } = await login.json();
    const bridge = await request('/api/auth/bridge', {
      origin,
      authorization: 'Bearer ' + access_token,
    });
    assert.equal(bridge.status, 204);
    return bridge.headers
      .getSetCookie()
      .map(value => value.split(';')[0])
      .join('; ');
  }
  const [cookie, paidCookie] = await Promise.all([
    cookieFor('preview-discount@example.test'),
    cookieFor('preview-admin@example.test'),
  ]);
  const endpoint = '/api/engagement-discount/eligibility';
  assert.equal((await request(endpoint, { origin })).status, 401);
  assert.equal(
    (await request(endpoint, { origin: 'https://foreign.example.test', cookie })).status,
    403
  );
  const paid = await request(endpoint, { origin, cookie: paidCookie });
  assert.equal(paid.status, 200);
  assert.deepEqual(await paid.json(), { eligible: false, reason: 'not_free_user' });
  const offers = await Promise.all(
    Array.from({ length: 8 }, () =>
      request(endpoint, {
        origin,
        cookie: cookie,
        'x-user-id': '63333333-3333-4333-8333-333333333333',
      })
    )
  );
  for (const offer of offers) assert.equal(offer.status, 200);
  const eligible = (await Promise.all(offers.map(offer => offer.json()))).filter(
    offer => offer.eligible
  );
  assert.equal(eligible.length, 1);
  assert.equal(eligible[0].discountPercent, 20);
}
let banditMetadata;
if (banditPurchase) {
  const assignmentKey = 'preview-bandit-' + randomUUID();
  const replies = await Promise.all(
    Array.from({ length: 8 }, () =>
      request(
        '/api/experiments/assign',
        { 'content-type': 'application/json' },
        JSON.stringify({
          experimentKey: 'preview-bandit',
          assignmentKey,
          assignmentScope: 'session',
          surface: 'preview',
        })
      )
    )
  );
  for (const reply of replies) assert.equal(reply.status, 200);
  const [first, ...others] = await Promise.all(replies.map(reply => reply.json()));
  assert.ok(first.assignment);
  for (const other of others) assert.deepEqual(other.assignment, first.assignment);
  const geoPath = origin + '/api/geo?__preview_country=BR';
  assert.equal((await fetch(geoPath)).status, 401);
  const geo = await fetch(geoPath, { headers: { authorization: 'Bearer ' + operator } });
  assert.equal(geo.status, 200);
  const quote = await geo.json();
  assert.equal(quote.banditArmId, 3922);
  assert.equal(quote.discountPercent, 45);
  assert.equal(first.assignment.armId, 3921);
  assert.equal(first.assignment.armKey, 'fixture');
  banditMetadata = {
    exp_key: first.assignment.experimentKey,
    exp_ctx: first.assignment.contextKey,
    exp_arm_id: String(first.assignment.armId),
    exp_arm_key: first.assignment.armKey,
    exp_assign_key: assignmentKey,
    bandit_arm_id: String(quote.banditArmId),
  };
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
        ...((lifecyclePurchase || banditPurchase) && { amount_total: 412, currency: 'usd' }),
        metadata: applicationPurchase
          ? {
              preview_purchase: 'application',
              user_id: userId,
              credits: '6',
              ...(discountPurchase && { engagement_discount_applied: 'true' }),
              ...banditMetadata,
            }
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
