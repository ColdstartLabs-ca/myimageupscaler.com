import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { hobby, pro } from './subscription-plan-change-fixture.mjs';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const path = '/api/subscriptions/retention-offer';
const offerRequest = { reason: 'too_expensive' };
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const send = (path, body, headers = {}, method = 'POST') =>
  fetch(origin + path, {
    method,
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
  const cookie = bridge.headers.getSetCookie()[0]?.split(';')[0];
  assert.ok(cookie);
  const seeded = await send(
    '/__preview/credit-authority',
    {
      method: 'importBalances',
      args: [user.id, 20, 5],
    },
    { authorization: 'Bearer ' + operator }
  );
  assert.equal(seeded.status, 200, await seeded.clone().text());
  return cookie;
}

const [owner, holdout] = await Promise.all([
  session('preview-change-retention@example.test'),
  session('preview-retention-holdout@example.test'),
]);
assert.equal((await send(path, offerRequest, {}, 'PUT')).status, 401);
assert.equal(
  (await send(path, offerRequest, { cookie: owner, origin: 'https://foreign.example.test' }, 'PUT'))
    .status,
  403
);
const denied = await send(path, offerRequest, { cookie: holdout });
assert.equal(denied.status, 200);
assert.deepEqual(await denied.json(), { data: { offer: null } });
assert.equal((await send(path, offerRequest, { cookie: holdout }, 'PUT')).status, 409);

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const [name, value] = owner.split(/=(.*)/s);
  await page.context().addCookies([{ name, value, url: origin, httpOnly: true, secure: true }]);
  await page.goto(origin + '/dashboard/billing');
  await page.getByRole('tab', { name: 'Subscription', exact: true }).click();
  await page.getByRole('button', { name: /^Cancel subscription$/i }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Too expensive', { exact: true }).click();
  const offered = page.waitForResponse(
    response => new URL(response.url()).pathname === path && response.request().method() === 'POST'
  );
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  const offer = await offered;
  assert.equal(offer.status(), 200, await offer.text());
  assert.equal((await offer.json()).data.offer.targetPlanKey, 'hobby');
  const accepted = page.waitForResponse(
    response => new URL(response.url()).pathname === path && response.request().method() === 'PUT'
  );
  await dialog.getByRole('button', { name: 'Change Plan', exact: true }).click();
  const change = await accepted;
  assert.equal(change.status(), 200, await change.text());
  assert.equal((await change.json()).data.scheduled_price_id, hobby);
  await dialog.waitFor({ state: 'hidden' });
} finally {
  await browser.close();
}
const repeated = await send(path, offerRequest, { cookie: owner }, 'PUT');
assert.equal(repeated.status, 200, await repeated.clone().text());
assert.deepEqual((await repeated.json()).data, {
  subscription_id: 'sub_preview_change_retention',
  status: 'scheduled',
  scheduled_price_id: hobby,
  effective_immediately: false,
  effective_date: '2027-01-04T08:00:00.000Z',
  idempotent_replay: true,
});
const account = await fetch(origin + '/api/me', {
  headers: { cookie: owner },
  signal: AbortSignal.timeout(20_000),
});
assert.equal(account.status, 200);
const { subscription } = await account.json();
assert.equal(subscription.price_id, pro);
assert.equal(subscription.scheduled_price_id, hobby);
console.log(
  'Chromium accepted the treatment offer. Held-out, anonymous and cross-origin requests were blocked, and replay returned the saved schedule.'
);
