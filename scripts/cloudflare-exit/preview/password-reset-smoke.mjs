import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const operator = (await readFile(process.argv[2], 'utf8')).trim();
const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const email = 'preview-reset@example.test';
const userId = '64333333-3333-4333-8333-333333333333';
const original = 'PreviewOnly2026!';
const password = 'ResetPreview-' + randomUUID();
const authorized = { authorization: 'Bearer ' + operator };
const request = (path, init) =>
  fetch(origin + path, { ...init, signal: AbortSignal.timeout(25_000) });
const post = (path, body, headers = {}) =>
  request(path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const mail = '/__preview/reset-mail';
assert.equal((await request(mail)).status, 401);
assert.equal((await request(mail, { method: 'DELETE', headers: authorized })).status, 204);
assert.equal(
  (
    await post(
      '/__preview/credit-authority',
      { method: 'importBalances', args: [userId, 0, 0] },
      authorized
    )
  ).status,
  200
);
const signIn = await post('/__preview/supabase/auth/v1/token?grant_type=password', {
  email,
  password: original,
});
assert.equal(signIn.status, 200);
const legacy = { authorization: 'Bearer ' + (await signIn.json()).access_token };
const bridge = await post('/api/auth/bridge', {}, legacy);
assert.equal(bridge.status, 204);
const oldCookie = bridge.headers
  .getSetCookie()
  .map(value => value.split(';')[0])
  .join('; ');
assert.ok(oldCookie);
assert.equal((await request('/api/me', { headers: { cookie: oldCookie } })).status, 200);

const requestReset = '/api/auth/request-password-reset';
const reset = '/api/auth/reset-password';
assert.equal(
  (await post(requestReset, { email }, { origin: 'https://foreign.example.test' })).status,
  403
);
const unknown = await post(requestReset, { email: 'unregistered-preview@example.test' });
assert.equal(unknown.status, 200);
assert.equal((await request(mail, { headers: authorized })).status, 404);
const known = await post(requestReset, { email });
assert.equal(known.status, 200);
assert.deepEqual(await known.json(), await unknown.json());
let link;
for (let attempt = 0; attempt < 20 && !link; attempt++) {
  const delivered = await request(mail, { headers: authorized });
  if (delivered.ok) link = await delivered.text();
  else await delay(500);
}
assert.ok(link, 'The preview email provider did not deliver the reset link');
const token = new URLSearchParams(new URL(link).hash.slice(1)).get('token');
assert.ok(token);

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  // Avoid Playwright's error logging for navigation since the URL contains a credential.
  await page.goto(link).catch(() => {
    throw new Error('Password reset form did not load');
  });
  await page.getByPlaceholder('New Password', { exact: true }).fill(password);
  await page.getByPlaceholder('Confirm New Password', { exact: true }).fill(password);
  const resetReply = page.waitForResponse(response => new URL(response.url()).pathname === reset);
  await page.getByRole('button', { name: 'Set New Password' }).click();
  assert.equal((await resetReply).status(), 200);
  await page.waitForURL(origin + '/');

  await page
    .getByRole('button', { name: /^sign in$/i })
    .filter({ visible: true })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[type=email]').fill(email);
  await dialog.locator('input[type=password]').fill(password);
  const nativeReply = page.waitForResponse(
    response => new URL(response.url()).pathname === '/api/auth/sign-in/email'
  );
  await dialog.getByRole('button', { name: /^sign in$/i }).click();
  assert.equal((await nativeReply).status(), 200);
  await page.waitForURL('**/dashboard');
  const signedIn = await page.request.get(origin + '/api/me');
  assert.equal(signedIn.status(), 200);
  assert.equal((await signedIn.json()).userId, userId);
} finally {
  await browser.close();
}
assert.equal((await post(reset, { token, newPassword: password })).status, 400);
assert.equal((await request('/api/me', { headers: { cookie: oldCookie } })).status, 401);
assert.equal((await request('/api/me', { headers: legacy })).status, 401);
assert.equal((await post('/api/auth/bridge', {}, legacy)).status, 401);
assert.equal((await post('/api/auth/sign-in/email', { email, password: original })).status, 401);
assert.equal((await request(mail, { method: 'DELETE', headers: authorized })).status, 204);
console.log(
  'Preview browser completed password recovery and signed in to the same account. Prior credentials and reset link were rejected.'
);
