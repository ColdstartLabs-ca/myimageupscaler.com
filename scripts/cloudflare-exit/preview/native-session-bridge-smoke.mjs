import assert from 'node:assert/strict';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const request = (path, init) =>
  fetch(origin + path, { ...init, signal: AbortSignal.timeout(25_000) });

async function signIn(email) {
  const response = await request('/__preview/supabase/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'PreviewOnly2026!' }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

const [owner, other] = await Promise.all([
  signIn('preview@example.test'),
  signIn('preview-alt@example.test'),
]);
const bridge = (session, options = {}) =>
  request('/api/auth/bridge', {
    method: 'POST',
    headers: {
      origin,
      ...(session && { authorization: 'Bearer ' + session.access_token }),
      ...options,
    },
  });
assert.equal((await bridge(null, { 'x-user-id': owner.user.id })).status, 401);
assert.equal((await bridge(owner, { origin: 'https://another.example.test' })).status, 403);
const [response, concurrent] = await Promise.all([
  bridge(owner, { 'x-user-id': other.user.id, 'x-user-email': other.user.email }),
  bridge(owner),
]);
assert.equal(response.status, 204, await response.text());
assert.equal(concurrent.status, 204, await concurrent.text());
assert.equal(response.headers.get('cache-control'), 'private, no-store');
const cookies = response.headers.getSetCookie();
assert.deepEqual(concurrent.headers.getSetCookie(), cookies);
assert.ok(cookies.some(cookie => /HttpOnly/i.test(cookie) && /Secure/i.test(cookie)));
const cookie = cookies.map(value => value.split(';')[0]).join('; ');
const session = await request('/api/auth/get-session', { headers: { cookie } });
assert.equal((await session.json()).user.id, owner.user.id);
assert.equal((await bridge(null, { cookie })).status, 401);

const account = await request('/api/me?userId=' + other.user.id, {
  headers: { cookie, 'x-user-id': other.user.id },
});
assert.equal(account.status, 200, await account.clone().text());
assert.equal(account.headers.get('cache-control'), 'private, no-store');
const profile = await account.json();
assert.equal(profile.userId, owner.user.id);
assert.equal(profile.profile.id, owner.user.id);
assert.equal((await request('/api/me', { headers: { cookie: cookie + 'invalid' } })).status, 401);
assert.equal(
  (await request('/api/me', { headers: { cookie, authorization: 'Bearer invalid' } })).status,
  401
);

const replay = await bridge(owner, { cookie });
assert.equal(replay.status, 204);
assert.deepEqual(replay.headers.getSetCookie(), []);
const refreshed = await request('/__preview/supabase/auth/v1/token?grant_type=refresh_token', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ refresh_token: owner.refresh_token }),
});
assert.equal(refreshed.status, 200);
const afterRefresh = await bridge(await refreshed.json());
assert.equal(afterRefresh.status, 204);
assert.deepEqual(afterRefresh.headers.getSetCookie(), cookies);
const wrongSession = await bridge(other, { cookie });
assert.equal(wrongSession.status, 409);
assert.deepEqual(wrongSession.headers.getSetCookie(), []);
const signedOut = await request('/api/auth/sign-out', {
  method: 'POST',
  headers: { origin, cookie },
});
assert.equal(signedOut.status, 200);
assert.equal((await request('/api/me', { headers: { cookie } })).status, 401);

const linkedAgain = await bridge(owner);
assert.equal(linkedAgain.status, 204);
const linkedCookie = linkedAgain.headers
  .getSetCookie()
  .map(value => value.split(';')[0])
  .join('; ');
assert.notEqual(linkedCookie, cookie);
const sourceLogout = await request('/__preview/supabase/auth/v1/logout', {
  method: 'POST',
  headers: { authorization: 'Bearer ' + owner.access_token },
});
assert.equal(sourceLogout.status, 204);
assert.equal((await request('/api/me', { headers: { cookie: linkedCookie } })).status, 401);
assert.equal((await bridge(owner)).status, 401);
const claims = JSON.parse(Buffer.from(owner.access_token.split('.')[1], 'base64url').toString());
console.log(JSON.stringify({ userId: owner.user.id, revokedLegacySessionId: claims.session_id }));
