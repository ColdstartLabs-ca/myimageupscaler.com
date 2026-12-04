import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const priceId = 'price_preview_credit_pack_small';
const send = (path, body, headers = {}) =>
  fetch(origin + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });

async function signIn(email) {
  const login = await send('/__preview/supabase/auth/v1/token?grant_type=password', {
    email,
    password: 'PreviewOnly2026!',
  });
  assert.equal(login.status, 200);
  const { access_token } = await login.json();
  const bridge = await send('/api/auth/bridge', undefined, {
    authorization: 'Bearer ' + access_token,
  });
  assert.equal(bridge.status, 204);
  const cookie = bridge.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ');
  assert.ok(cookie);
  return cookie;
}

const [admin, regular, subscriber] = await Promise.all([
  signIn('preview-admin@example.test'),
  signIn('preview@example.test'),
  signIn('preview-plan-change@example.test'),
]);
const path = '/api/checkout';
const request = {
  priceId,
  metadata: {
    funnel_schema_version: '1',
    funnel_attempt_id: 'fa_preview_' + randomUUID(),
    entry_surface: 'purchase_modal',
    checkout_trigger: 'purchase_modal',
  },
  autoTopUp: { enabled: true, thresholdCredits: 3 },
};
assert.equal((await send(path, request)).status, 401);
assert.equal(
  (await send(path, request, { cookie: admin, origin: 'https://foreign.example.test' })).status,
  403
);
assert.equal(
  (await send(path, { ...request, successUrl: 'https://foreign.example.test' }, { cookie: admin }))
    .status,
  400
);
const denied = await send(path, request, {
  cookie: regular,
  'x-user-id': '63333333-3333-4333-8333-333333333333',
});
assert.equal(denied.status, 403);
assert.equal((await denied.json()).error.code, 'AUTO_TOP_UP_NOT_ELIGIBLE');
const plan = await send(path, { priceId: 'price_preview_hobby_monthly' }, { cookie: subscriber });
assert.equal(plan.status, 400);
assert.equal((await plan.json()).error.code, 'ALREADY_SUBSCRIBED');

const receipts = await Promise.all(
  Array.from({ length: 3 }, async () => {
    const response = await send(path, request, { cookie: admin });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result.error));
    assert.equal(result.success, true);
    assert.match(result.data.sessionId, /^cs_test_preview_checkout_[a-f0-9]{32}$/);
    assert.equal(new URL(result.data.url).origin, origin);
    return result.data.sessionId;
  })
);
assert.equal(new Set(receipts).size, 1);
console.log(JSON.stringify({ sessionId: receipts[0], deliveries: receipts.length }));
