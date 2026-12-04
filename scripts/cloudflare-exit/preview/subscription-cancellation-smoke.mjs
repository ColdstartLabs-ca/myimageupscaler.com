import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const cancelPath = '/api/subscriptions/cancel';
const subject = 'sub_preview_cancel_plan';
const reason = 'Too expensive';
const send = (path, body, headers = {}) =>
  fetch(origin + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });

async function session(email) {
  const legacy = await send('/__preview/supabase/auth/v1/token?grant_type=password', {
    email,
    password: 'PreviewOnly2026!',
  });
  assert.equal(legacy.status, 200);
  const { user, access_token: token } = await legacy.json();
  const bridge = await send('/api/auth/bridge', {}, { authorization: 'Bearer ' + token });
  assert.equal(bridge.status, 204);
  const cookie = bridge.headers.getSetCookie()[0].split(';')[0];
  assert.ok(cookie);
  return { id: user.id, cookie };
}

const [owner, outsider] = await Promise.all([
  session('preview-cancel-plan@example.test'),
  session('preview@example.test'),
]);

assert.equal((await send(cancelPath, { reason })).status, 401);
assert.equal(
  (
    await send(
      cancelPath,
      { reason },
      { cookie: owner.cookie, origin: 'https://foreign.example.test' }
    )
  ).status,
  403
);
assert.equal(
  (await send(cancelPath, { reason }, { cookie: outsider.cookie, 'X-User-Id': owner.id })).status,
  400
);

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const [name, value] = owner.cookie.split(/=(.*)/s);
  await page.context().addCookies([{ name, value, url: origin, httpOnly: true, secure: true }]);
  await page.goto(origin + '/dashboard/billing');
  await page.getByRole('tab', { name: 'Subscription', exact: true }).click();
  const button = page.getByRole('button', { name: /^Cancel subscription$/i });
  await button.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText(reason, { exact: true }).click();
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  const confirmed = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === cancelPath && response.request().method() === 'POST'
  );
  await dialog.getByRole('button', { name: 'Yes, Cancel Subscription', exact: true }).click();
  const response = await confirmed;
  assert.equal(response.status(), 200, await response.text());
  assert.deepEqual((await response.json()).data, {
    subscription_id: subject,
    cancel_at_period_end: true,
    current_period_end: 1800000000,
  });
  await button.waitFor({ state: 'hidden' });
} finally {
  await browser.close();
}

const account = await fetch(origin + '/api/me', {
  headers: { cookie: owner.cookie },
  signal: AbortSignal.timeout(20_000),
});
assert.equal(account.status, 200);
const { profile, subscription } = await account.json();
assert.equal(profile.subscription_credits_balance, 20);
assert.equal(profile.purchased_credits_balance, 5);
assert.equal(subscription.id, subject);
assert.equal(subscription.status, 'active');
assert.equal(subscription.price_id, 'price_preview_pro_monthly');
assert.equal(subscription.cancel_at_period_end, true);
assert.equal(subscription.scheduled_price_id, null);
const repeated = await send(cancelPath, { reason }, { cookie: owner.cookie });
assert.equal(repeated.status, 200, await repeated.clone().text());
console.log('Chromium cancellation, owner isolation, continued plan access and replay passed.');
