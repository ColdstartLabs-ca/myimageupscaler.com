import assert from 'node:assert/strict';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const request = (path, body, headers = {}) =>
  fetch(origin + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });

async function signIn(email) {
  const login = await request('/__preview/supabase/auth/v1/token?grant_type=password', {
    email,
    password: 'PreviewOnly2026!',
  });
  assert.equal(login.status, 200);
  const { access_token } = await login.json();
  const bridge = await request('/api/auth/bridge', undefined, {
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

const [admin, regular] = await Promise.all([
  signIn('preview-admin@example.test'),
  signIn('preview@example.test'),
]);
const path = '/api/admin/recovery-cohorts/import';
const parameters = { cohortId: 'preview-recovery', audienceKey: 'checkout_abandoner' };
assert.equal((await request(path, parameters)).status, 401);
assert.equal((await request(path, parameters, { cookie: regular })).status, 403);
assert.equal(
  (await request(path, parameters, { cookie: admin, origin: 'https://foreign.example.test' }))
    .status,
  403
);

const importAsAdmin = async dryRun => {
  const response = await request(path, { ...parameters, dryRun }, { cookie: admin });
  const body = await response.json();
  assert.equal(response.status, 200, body.error);
  assert.equal(body.success, true);
  assert.equal(body.totalMembers, 5);
  assert.equal(body.matchedProfiles, 4);
  assert.equal(body.unmatched, 1);
  assert.equal(body.skippedMissingEmail, 1);
  return body;
};
const dry = await importAsAdmin(true);
assert.equal(dry.upsertedIntents, 0);
assert.equal(dry.queuedEmails, 0);
const live = await importAsAdmin(false);
assert.equal(live.upsertedIntents, 1);
assert.equal(live.queuedEmails, 1);
const repeated = await importAsAdmin(false);
assert.equal(repeated.upsertedIntents, 0);
assert.equal(repeated.queuedEmails, 0);
assert.equal(repeated.duplicatePending, 2);
console.log(JSON.stringify({ dry, live, repeated }, null, 2));
