import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const operator = (await readFile(process.argv[2], 'utf8')).trim();
const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const email = 'preview-native-' + randomUUID() + '@example.test';
const password = 'RegisterPreview-' + randomUUID();
const authorized = { authorization: 'Bearer ' + operator };
const request = (path, init) =>
  fetch(origin + path, { ...init, signal: AbortSignal.timeout(25_000) });
const post = (path, body, headers = {}) =>
  request(path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const signupPath = '/api/auth/sign-up/email';
const confirmation = '/api/auth/verify-email';
const login = '/api/auth/sign-in/email';
const inbox = '/__preview/verification-mail?email=' + encodeURIComponent(email);
const signupBody = { name: 'Synthetic registration', email, password };
assert.equal((await request(inbox)).status, 401);
assert.equal(
  (await post(signupPath, signupBody, { origin: 'https://foreign.example.test' })).status,
  403
);

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.goto(origin);
  await page
    .getByRole('button', { name: /^sign in$/i })
    .filter({ visible: true })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /don't have an account/i }).click();
  await dialog.locator('input[type=email]').fill(email);
  await dialog.locator('input[name=password]').fill(password);
  await dialog.locator('input[name=passwordConfirmation]').fill(password);
  await dialog.getByRole('checkbox').check();
  const registered = page.waitForResponse(
    response => new URL(response.url()).pathname === signupPath
  );
  await dialog.getByRole('button', { name: /^create account$/i }).click();
  const signup = await registered;
  assert.equal(signup.status(), 200);
  await page.waitForURL('**/verify-email');
  assert.equal((await page.request.get(origin + '/api/me')).status(), 401);

  let link;
  for (let attempt = 0; attempt < 20 && !link; attempt++) {
    const delivered = await request(inbox, { headers: authorized });
    if (delivered.ok) link = await delivered.text();
    else await delay(500);
  }
  assert.ok(link, 'Verification email was not delivered to the synthetic inbox');
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get('native');
  assert.ok(token);
  const before = await post(login, { email, password });
  assert.equal(before.status, 403);
  assert.equal(before.headers.get('set-cookie'), null);
  assert.equal(
    (await post(confirmation, { token }, { origin: 'https://foreign.example.test' })).status,
    403
  );
  assert.equal((await post(confirmation, { token: 'bad' })).status, 400);

  const verified = page.waitForResponse(
    response => new URL(response.url()).pathname === confirmation
  );
  await page.goto(link).catch(() => {
    throw new Error('Email confirmation page did not load');
  });
  assert.equal((await verified).status(), 200);
  await page.getByRole('heading', { name: /email confirmed/i }).waitFor({ state: 'visible' });
  assert.equal((await page.request.get(origin + '/api/me')).status(), 401);
  const replay = await post(confirmation, { token });
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('set-cookie'), null);
  const duplicate = await post(signupPath, signupBody);
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), { success: true });

  await page.getByRole('button', { name: 'Log In Now' }).click();
  await dialog.locator('input[type=email]').fill(email);
  await dialog.locator('input[type=password]').fill(password);
  await dialog.getByRole('button', { name: /^sign in$/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 20_000 });
  const me = await page.request.get(origin + '/api/me');
  assert.equal(me.status(), 200);
  const { userId, profile } = await me.json();
  assert.match(userId, /^[a-f0-9-]{36}$/);
  assert.equal(profile.subscription_credits_balance, 5);
  assert.equal(profile.purchased_credits_balance, 0);
  assert.equal((await request(inbox, { method: 'DELETE', headers: authorized })).status, 204);
  console.log(
    JSON.stringify({ userId, subscriptionCredits: profile.subscription_credits_balance })
  );
} finally {
  await browser.close();
}
