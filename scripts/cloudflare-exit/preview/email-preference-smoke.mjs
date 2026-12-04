import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const ownerId = '66333333-3333-4333-8333-333333333333';
const neighborId = '62333333-3333-4333-8333-333333333333';
const endpoint = '/api/email/preferences';
const send = (path, init) => fetch(origin + path, { ...init, signal: AbortSignal.timeout(25_000) });
async function cookieFor(email) {
  const login = await send('/__preview/supabase/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'PreviewOnly2026!' }),
  });
  assert.equal(login.status, 200);
  const { access_token } = await login.json();
  const bridge = await send('/api/auth/bridge', {
    method: 'POST',
    headers: { origin, authorization: 'Bearer ' + access_token },
  });
  assert.equal(bridge.status, 204);
  return bridge.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ');
}

const setup = await send('/__preview/credit-authority', {
  method: 'POST',
  headers: { origin, 'content-type': 'application/json', authorization: 'Bearer ' + operator },
  body: JSON.stringify({ method: 'importBalances', args: [ownerId, 0, 0] }),
});
assert.equal(setup.status, 200);
const [cookie, neighborCookie] = await Promise.all([
  cookieFor('preview-prefs@example.test'),
  cookieFor('preview-signup-paywalled@example.test'),
]);
const defaults = { marketing_emails: true, product_updates: true, low_credit_alerts: true };
const patch = (changes, headers = {}) =>
  send(endpoint, {
    method: 'PATCH',
    headers: { cookie, origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(changes),
  });
assert.equal((await send(endpoint)).status, 401);
assert.deepEqual((await (await send(endpoint, { headers: { cookie } })).json()).data, defaults);
assert.equal((await patch({ marketing_emails: 'false' })).status, 400);
assert.equal(
  (await patch({ marketing_emails: false }, { origin: 'https://foreign.example.test' })).status,
  403
);
const changed = await patch(
  { product_updates: false, user_id: neighborId },
  { 'x-user-id': neighborId }
);
assert.equal(changed.status, 200);
assert.equal((await changed.json()).data.user_id, ownerId);
assert.deepEqual(
  (await (await send(endpoint, { headers: { cookie: neighborCookie } })).json()).data,
  defaults
);

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const [name, value] = cookie.split(';')[0].split(/=(.*)/s);
  await page.context().addCookies([{ name, value, url: origin, secure: true, httpOnly: true }]);
  await page.goto(origin + '/dashboard/settings');
  await page.getByRole('tab', { name: 'Notifications' }).click();
  const row = page.locator('label').filter({ hasText: 'Marketing emails' });
  const update = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === endpoint && response.request().method() === 'PATCH'
  );
  await row.getByRole('button').click();
  assert.equal((await update).status(), 200);
  const reread = await page.request.get(origin + endpoint);
  assert.equal(reread.status(), 200);
  const { data } = await reread.json();
  assert.equal(data.user_id, ownerId);
  assert.equal(data.product_updates, false);
  assert.equal(data.marketing_emails, false);
  assert.equal(data.low_credit_alerts, true);
} finally {
  await browser.close();
}
console.log(
  'Preview Notifications saved the owner switches and kept the other account at its defaults.'
);
