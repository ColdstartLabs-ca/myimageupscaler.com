import assert from 'node:assert/strict';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const request = (path, init) =>
  fetch(origin + path, { ...init, signal: AbortSignal.timeout(25_000) });

async function session(email) {
  const legacy = await request('/__preview/supabase/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'PreviewOnly2026!' }),
  });
  assert.equal(legacy.status, 200);
  const { access_token, user } = await legacy.json();
  const bridge = await request('/api/auth/bridge', {
    method: 'POST',
    headers: { origin, authorization: 'Bearer ' + access_token },
  });
  assert.equal(bridge.status, 204);
  const cookie = bridge.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ');
  assert.ok(cookie);
  return { id: user.id, cookie, authorization: 'Bearer ' + access_token };
}

async function setup(headers, requestOrigin = origin) {
  return request('/api/users/setup', {
    method: 'POST',
    headers: { ...headers, origin: requestOrigin, 'content-type': 'application/json' },
    body: '{}',
  });
}
async function homeBalance(cookie) {
  const response = await request('/api/me', { headers: { cookie } });
  assert.equal(response.status, 200);
  const { profile } = await response.json();
  return profile.subscription_credits_balance + profile.purchased_credits_balance;
}

const [standard, paywalled, historical] = await Promise.all([
  session('preview-signup@example.test'),
  session('preview-signup-paywalled@example.test'),
  session('preview@example.test'),
]);
assert.equal(await homeBalance(standard.cookie), 0);
assert.equal(await homeBalance(paywalled.cookie), 0);
const blocked = await setup({ cookie: standard.cookie }, 'https://foreign.example.test');
assert.equal(blocked.status, 403);
assert.equal((await setup({ 'X-User-Id': standard.id })).status, 401);
const freeModels = await request('/api/models', { headers: { cookie: standard.cookie } });
assert.equal((await freeModels.json()).userTier, 'free');
const results = await Promise.all(
  Array.from({ length: 8 }, async (_, index) => {
    const response = await setup({
      ...(index % 2 ? { cookie: standard.cookie } : { authorization: standard.authorization }),
      'X-User-Id': paywalled.id,
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  })
);
assert.ok(
  results.every(result => result.setupStatus === 'complete' && !result.creditGrantDeferred)
);
const signups = results.filter(result => result.accountCreated);
assert.equal(signups.length, 1);
assert.equal(signups[0].signupUserId, standard.id);
assert.equal(await homeBalance(standard.cookie), 5);
assert.equal(await homeBalance(paywalled.cookie), 0);
const zero = await setup({ cookie: paywalled.cookie });
assert.equal(zero.status, 200);
assert.equal((await zero.json()).creditGrantDeferred, undefined);
assert.equal((await (await setup({ cookie: paywalled.cookie })).json()).alreadySetup, true);
assert.equal(await homeBalance(paywalled.cookie), 0);
assert.equal((await (await setup({ cookie: historical.cookie })).json()).alreadySetup, true);
assert.equal(await homeBalance(historical.cookie), 65);
console.log(
  JSON.stringify({
    standard: standard.id,
    paywalled: paywalled.id,
    requests: results.length,
    grant: 5,
    zeroGrant: 0,
    firstAuthSession: signups.length,
  })
);
