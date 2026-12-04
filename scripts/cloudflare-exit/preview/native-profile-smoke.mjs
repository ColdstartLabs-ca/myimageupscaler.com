import assert from 'node:assert/strict';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const request = (path, options) =>
  fetch(origin + path, { ...options, signal: AbortSignal.timeout(20_000) });

async function signIn(email) {
  const login = await request('/__preview/supabase/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'PreviewOnly2026!' }),
  });
  assert.equal(login.status, 200);
  const { access_token, user } = await login.json();
  const authorization = 'Bearer ' + access_token;
  const bridge = await request('/api/auth/bridge', {
    method: 'POST',
    headers: { origin, authorization },
  });
  assert.equal(bridge.status, 204);
  const cookie = bridge.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ');
  assert.ok(cookie);
  return { id: user.id, cookie, authorization };
}

const [owner, admin] = await Promise.all([
  signIn('preview@example.test'),
  signIn('preview-admin@example.test'),
]);
const example = '/api/protected/example';
assert.equal((await request(example, { headers: { 'x-user-id': admin.id } })).status, 401);
const profile = await request(example + '?userId=' + admin.id, {
  headers: { cookie: owner.cookie, 'x-user-id': admin.id },
});
assert.equal(profile.status, 200);
assert.equal((await profile.json()).user.profile.id, owner.id);
const oldProfile = await request(example, { headers: { authorization: owner.authorization } });
assert.equal(oldProfile.status, 200);
assert.equal((await oldProfile.json()).user.profile.id, owner.id);

const send = (headers = {}, to = 'preview-admin-mail@example.test') =>
  request('/api/email/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, ...headers },
    body: JSON.stringify({ to, template: 'welcome', data: { userName: 'Preview' } }),
  });
assert.equal((await send()).status, 401);
assert.equal((await send({ cookie: owner.cookie, 'x-user-id': admin.id })).status, 403);
assert.equal(
  (await send({ cookie: admin.cookie, origin: 'https://foreign.example.test' })).status,
  403
);
const sent = await send({ cookie: admin.cookie });
assert.equal(sent.status, 200);
const receipt = await sent.json();
assert.equal(receipt.success, true);
assert.equal(receipt.provider, 'cloudflare');
assert.match(receipt.messageId, /^cloudflare-accepted-[a-f0-9-]{36}$/);
console.log(
  'Native and legacy profile ownership, native admin-only fixture email and origin checks passed.'
);
