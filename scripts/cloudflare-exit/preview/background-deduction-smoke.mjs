import assert from 'node:assert/strict';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const request = (path, init) =>
  fetch(origin + path, { ...init, signal: AbortSignal.timeout(25_000) });

async function signIn(email) {
  const legacy = await request('/__preview/supabase/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'PreviewOnly2026!' }),
  });
  assert.equal(legacy.status, 200);
  return legacy.json();
}
const [standard, paywalled] = await Promise.all([
  signIn('preview-signup@example.test'),
  signIn('preview-signup-paywalled@example.test'),
]);
const bridge = await request('/api/auth/bridge', {
  method: 'POST',
  headers: { origin, authorization: 'Bearer ' + standard.access_token },
});
assert.equal(bridge.status, 204);
const cookie = bridge.headers
  .getSetCookie()
  .map(value => value.split(';')[0])
  .join('; ');
assert.ok(cookie);

const deduct = (headers, requestOrigin = origin) =>
  request('/api/bg-removal/deduct', {
    method: 'POST',
    headers: { ...headers, origin: requestOrigin },
  });
assert.equal((await deduct({ 'X-User-Id': standard.user.id })).status, 401);
assert.equal((await deduct({ cookie }, 'https://foreign.example.test')).status, 403);
const freeLimit = await deduct({ authorization: 'Bearer ' + paywalled.access_token });
assert.equal(freeLimit.status, 402);
assert.equal((await freeLimit.json()).error.code, 'FREE_LIMIT_EXCEEDED');

const me = await request('/api/me', { headers: { cookie } });
const { profile } = await me.json();
const start = profile.subscription_credits_balance + profile.purchased_credits_balance;
assert.equal(start, 5);
const debit = await deduct({ cookie, 'X-User-Id': paywalled.user.id });
assert.equal(debit.status, 200, await debit.clone().text());
assert.deepEqual(await debit.json(), { success: true, creditsUsed: 1, creditsRemaining: 4 });
console.log(JSON.stringify({ owner: standard.user.id, excluded: paywalled.user.id, remaining: 4 }));
