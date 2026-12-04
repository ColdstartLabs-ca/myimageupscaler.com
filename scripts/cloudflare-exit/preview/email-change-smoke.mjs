import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const fixtureAddress = () => 'preview-native-' + randomUUID() + '@example.test';
const email = fixtureAddress();
const newEmail = fixtureAddress();
const password = randomUUID() + '!2aA';
const post = (path, body) =>
  fetch(origin + '/api/auth/' + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
const mailbox = async (address, fragment) => {
  for (let attempt = 0; attempt < 15; attempt++) {
    const response = await fetch(
      origin + '/__preview/verification-mail?email=' + encodeURIComponent(address),
      { headers: { authorization: 'Bearer ' + operator }, signal: AbortSignal.timeout(8_000) }
    );
    if (response.ok) {
      const link = new URL(await response.text());
      assert.equal(link.origin, origin);
      const token = new URLSearchParams(link.hash.slice(1)).get(fragment);
      if (token) return { link: link.href, token };
    } else {
      assert.equal(response.status, 404);
    }
    await delay(400);
  }
  assert.fail('Synthetic email was not delivered');
};

assert.equal(
  (await post('sign-up/email', { name: 'Email change fixture', email, password })).status,
  200
);
const signup = await mailbox(email, 'native');
assert.equal((await post('verify-email', { token: signup.token })).status, 200);

const browser = await chromium.launch({ headless: true });
try {
  const owner = await browser.newContext();
  const login = await owner.request.post(origin + '/api/auth/sign-in/email', {
    headers: { origin },
    data: { email, password },
  });
  assert.equal(login.status(), 200);
  const { id: userId } = (await login.json()).user;
  const page = await owner.newPage();
  await page.goto(origin + '/dashboard/settings');
  await page.getByLabel('New email address', { exact: true }).fill(newEmail, { timeout: 15_000 });
  await page.getByRole('button', { name: 'Change Email', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'approval link' }).waitFor();
  const oldApproval = await mailbox(email, 'change-email');
  const newInbox = await fetch(
    origin + '/__preview/verification-mail?email=' + encodeURIComponent(newEmail),
    { headers: { authorization: 'Bearer ' + operator } }
  );
  assert.equal(newInbox.status, 404);
  await page.goto(oldApproval.link);
  await page.getByText('Check your new inbox to confirm the change.', { exact: true }).waitFor();
  const before = await owner.request.get(origin + '/api/auth/get-session');
  assert.ok(before.ok());
  assert.equal((await before.json()).user.email, email);

  const approval = await mailbox(newEmail, 'change-email');
  const mailboxTab = await browser.newPage();
  await mailboxTab.goto(approval.link);
  await mailboxTab.getByText('Your email address has been updated.', { exact: true }).waitFor();
  const after = await owner.request.get(origin + '/api/auth/get-session');
  assert.ok(after.ok());
  const verified = (await after.json()).user;
  assert.equal(verified.email, newEmail);
  assert.equal(verified.id, userId);
  assert.equal((await post('email/confirm-change', { token: approval.token })).status, 400);
  assert.equal((await post('sign-in/email', { email, password })).status, 401);
  const next = await post('sign-in/email', { email: newEmail, password });
  assert.equal(next.status, 200);
  assert.equal((await next.json()).user.id, userId);
  console.log(
    JSON.stringify({ userId, twoInboxes: true, emailUpdated: true, replayRejected: true })
  );
} finally {
  await browser.close();
}
