import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const hobby = 'price_preview_hobby_monthly';
const pack = 'price_preview_credit_pack_small';
const request = (path, headers, body) =>
  fetch(origin + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });

async function session(email) {
  const legacy = await request(
    '/__preview/supabase/auth/v1/token?grant_type=password',
    {},
    {
      email,
      password: 'PreviewOnly2026!',
    }
  );
  assert.equal(legacy.status, 200);
  const { access_token, user } = await legacy.json();
  const authorization = 'Bearer ' + access_token;
  const bridge = await request('/api/auth/bridge', { authorization });
  assert.equal(bridge.status, 204);
  const cookie = bridge.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ');
  assert.ok(cookie);
  return { user, cookie, authorization };
}

const [subscriber, free] = await Promise.all([
  session('preview-alt@example.test'),
  session('preview@example.test'),
]);
assert.equal((await request('/api/portal', {})).status, 401);
assert.equal(
  (
    await request('/api/portal', {
      cookie: subscriber.cookie,
      origin: 'https://foreign.example.test',
    })
  ).status,
  403
);
assert.equal(
  (await request('/api/portal', { cookie: free.cookie, 'X-User-Id': subscriber.user.id })).status,
  400
);
assert.equal(
  (
    await request(
      '/api/portal',
      { cookie: subscriber.cookie },
      { returnUrl: 'https://foreign.example.test/' }
    )
  ).status,
  400
);
const portal = await request('/api/portal', { cookie: subscriber.cookie });
assert.equal(portal.status, 200, await portal.clone().text());
assert.equal((await portal.json()).data.url, origin + '/dashboard/billing?previewPortal=1');
assert.equal(
  (await request('/api/portal', { authorization: subscriber.authorization })).status,
  200
);

const offerPath = '/api/checkout/offer';
assert.equal((await request(offerPath, {}, { priceId: hobby })).status, 401);
assert.equal(
  (await request(offerPath, { cookie: subscriber.cookie }, { priceId: hobby })).status,
  409
);
assert.equal(
  (
    await request(
      offerPath,
      { cookie: free.cookie, origin: 'https://foreign.example.test' },
      { priceId: hobby }
    )
  ).status,
  403
);
for (const [account, priceId] of [
  [free, hobby],
  [subscriber, pack],
]) {
  const offer = await request(offerPath, { cookie: account.cookie }, { priceId });
  assert.equal(offer.status, 200, await offer.clone().text());
  const { data } = await offer.json();
  assert.equal(data.priceId, priceId);
  assert.equal(data.discountPercent, 20);
  const [payload, signature] = data.offerToken.split('.');
  assert.ok(signature);
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  assert.equal(claims.userId, account.user.id);
  assert.equal(claims.priceId, priceId);
  assert.ok(claims.exp > Date.now());
}

const changeOwner = await session('preview-plan-change@example.test');
const changeCookie = { cookie: changeOwner.cookie };
const changePreview = '/api/subscription/preview-change';
const cancelChange = '/api/subscription/cancel-scheduled';
const expectedDate = new Date(1_800_000_000 * 1000).toISOString();
const currentPrice = 'price_preview_pro_monthly';
assert.equal((await request(changePreview, {}, { targetPriceId: hobby })).status, 401);
assert.equal(
  (await request(changePreview, changeCookie, { targetPriceId: currentPrice })).status,
  400
);
assert.equal(
  (await request(cancelChange, { cookie: free.cookie, 'X-User-Id': changeOwner.user.id })).status,
  400
);
assert.equal(
  (await request(cancelChange, { ...changeCookie, origin: 'https://foreign.example.test' })).status,
  403
);
const change = await request(changePreview, changeCookie, { targetPriceId: hobby });
assert.equal(change.status, 200, await change.clone().text());
const { data: quotation } = await change.json();
assert.equal(quotation.is_downgrade, true);
assert.equal(quotation.effective_date, expectedDate);
assert.equal(quotation.proration.amount_due, 0);
const cancel = await request(cancelChange, changeCookie);
assert.equal(cancel.status, 200, await cancel.clone().text());
const { data: canceled } = await cancel.json();
assert.equal(canceled.message, 'Scheduled change canceled successfully');
assert.equal(canceled.mock, undefined);
assert.equal((await request(cancelChange, changeCookie)).status, 400);
const account = await fetch(origin + '/api/me', {
  headers: changeCookie,
  signal: AbortSignal.timeout(20_000),
});
assert.equal(account.status, 200);
const afterCancel = (await account.json()).subscription;
assert.equal(afterCancel.status, 'active');
assert.equal(afterCancel.price_id, currentPrice);
assert.equal(afterCancel.scheduled_price_id, null);
assert.equal(afterCancel.scheduled_change_date, null);

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const [name, value] = subscriber.cookie.split(';')[0].split(/=(.*)/s);
  await page.context().addCookies([{ name, value, url: origin, httpOnly: true, secure: true }]);
  await page.goto(origin + '/dashboard/billing');
  await page.getByRole('tab', { name: 'Invoices' }).click();
  const create = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === '/api/portal' && response.request().method() === 'POST'
  );
  const navigate = page.waitForRequest(
    request =>
      request.isNavigationRequest() &&
      new URL(request.url()).searchParams.get('previewPortal') === '1'
  );
  const [response] = await Promise.all([
    create,
    navigate,
    page.getByRole('button', { name: 'Manage Subscription', exact: true }).click(),
  ]);
  assert.equal(response.status(), 200);
} finally {
  await browser.close();
}
console.log(
  'Native billing portal, browser redirect, offer eligibility and scheduled-change cancellation passed.'
);
