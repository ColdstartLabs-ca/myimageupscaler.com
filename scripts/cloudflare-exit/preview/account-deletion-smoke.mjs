import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const path = '/api/account/delete';
const email = 'preview-delete-account@example.test';
const fixture = '9de0ff2c-5199-46f8-96b6-b97c76cad61a';
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const send = (path, body, headers = {}) =>
  fetch(origin + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });

const legacy = await send('/__preview/supabase/auth/v1/token?grant_type=password', {
  email,
  password: 'PreviewOnly2026!',
});
assert.equal(legacy.status, 200);
const { user, access_token: token } = await legacy.json();
assert.equal(user.id, fixture);
const bridge = await send('/api/auth/bridge', {}, { authorization: 'Bearer ' + token });
assert.equal(bridge.status, 204);
const cookie = bridge.headers.getSetCookie()[0]?.split(';')[0];
assert.ok(cookie);

const seeded = await send(
  '/__preview/credit-authority',
  {
    method: 'importBalances',
    args: [fixture, 20, 5],
  },
  { authorization: 'Bearer ' + operator }
);
assert.equal(seeded.status, 200, await seeded.clone().text());
assert.equal((await send(path, {}, { 'X-User-Id': fixture })).status, 401);
assert.equal(
  (await send(path, {}, { cookie, origin: 'https://foreign.example.test' })).status,
  403
);

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const [name, value] = cookie.split(/=(.*)/s);
  await page.context().addCookies([{ name, value, url: origin, httpOnly: true, secure: true }]);
  await page.goto(origin + '/dashboard/settings');
  await page.getByRole('button', { name: 'Delete Account', exact: true }).click();
  const confirmation = page.getByRole('button', { name: 'Delete My Account', exact: true });
  assert.equal(await confirmation.isEnabled(), false);
  await page.locator('input[type=email]:enabled').fill(email);
  const deleted = page.waitForResponse(
    response => new URL(response.url()).pathname === path && response.request().method() === 'POST'
  );
  await confirmation.click();
  const response = await deleted;
  assert.equal(response.status(), 200, await response.text());
  assert.deepEqual(await response.json(), { success: true });
  await page.getByText('Account deleted', { exact: true }).waitFor();
} finally {
  await browser.close();
}
for (const headers of [{ cookie }, { authorization: 'Bearer ' + token }]) {
  const response = await fetch(origin + '/api/me', {
    headers,
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 401);
}
assert.equal(
  (await send('/api/auth/bridge', {}, { authorization: 'Bearer ' + token })).status,
  401
);
console.log(
  'Chromium confirmed fixture deletion. The previous native and legacy sessions were denied.'
);
