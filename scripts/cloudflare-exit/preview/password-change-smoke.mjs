import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const email = 'preview-native-' + randomUUID() + '@example.test';
const password = randomUUID() + '!2aA';
const newPassword = randomUUID() + '!2aB';
const post = (path, body, headers = {}) =>
  fetch(origin + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });

assert.equal(
  (await post('/api/auth/sign-up/email', { name: 'Password fixture', email, password })).status,
  200
);
let verification;
for (let attempt = 0; attempt < 10; attempt++) {
  const response = await fetch(
    origin + '/__preview/verification-mail?email=' + encodeURIComponent(email),
    {
      headers: { authorization: 'Bearer ' + operator },
      signal: AbortSignal.timeout(8_000),
    }
  );
  if (response.ok) {
    verification = new URLSearchParams(new URL(await response.text()).hash.slice(1)).get('native');
    break;
  }
  assert.equal(response.status, 404);
  await delay(300);
}
assert.ok(verification);
assert.equal((await post('/api/auth/verify-email', { token: verification })).status, 200);

const browser = await chromium.launch({ headless: true });
try {
  const current = await browser.newContext();
  const other = await browser.newContext();
  const signIn = context =>
    context.request.post(origin + '/api/auth/sign-in/email', {
      headers: { origin },
      data: { email, password },
    });
  const first = await signIn(current);
  assert.equal(first.status(), 200);
  const userId = (await first.json()).user.id;
  assert.equal((await signIn(other)).status(), 200);
  const cookie = (await current.cookies()).find(value =>
    value.name.includes('better-auth.session_token')
  );
  assert.ok(cookie && cookie.httpOnly);
  assert.equal(
    (
      await post(
        '/api/auth/password/change',
        { currentPassword: password, newPassword },
        {
          origin: 'https://foreign.example.test',
          cookie: cookie.name + '=' + cookie.value,
        }
      )
    ).status,
    403
  );

  const page = await current.newPage();
  const sourceRequests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/__preview/supabase/'))
      sourceRequests.push(true);
  });
  await page.goto(origin + '/dashboard/settings');
  await page
    .getByRole('button', { name: 'Change Password', exact: true })
    .click({ timeout: 15_000 });
  await page.getByPlaceholder('Current Password', { exact: true }).fill(password);
  await page.getByPlaceholder('New Password', { exact: true }).fill(newPassword);
  await page.getByPlaceholder('Confirm New Password', { exact: true }).fill(newPassword);
  const response = page.waitForResponse(
    value => new URL(value.url()).pathname === '/api/auth/password/change'
  );
  await page
    .locator('form')
    .filter({ has: page.getByPlaceholder('Current Password', { exact: true }) })
    .getByRole('button', { name: 'Change Password', exact: true })
    .click();
  assert.equal((await response).status(), 200);
  const me = await current.request.get(origin + '/api/me');
  assert.equal(me.status(), 200);
  const account = await me.json();
  assert.equal(account.userId, userId);
  assert.equal(account.canChangePassword, true);
  assert.equal((await other.request.get(origin + '/api/me')).status(), 401);
  assert.deepEqual(sourceRequests, []);
  await delay(11_000);
  assert.equal((await post('/api/auth/sign-in/email', { email, password })).status, 401);
  const replacement = await post('/api/auth/sign-in/email', { email, password: newPassword });
  assert.equal(replacement.status, 200);
  assert.equal((await replacement.json()).user.id, userId);
  console.log(
    JSON.stringify({
      userId,
      browserPasswordChanged: true,
      otherCookieRevoked: true,
      oldPasswordRejected: true,
    })
  );
} finally {
  await browser.close();
}
