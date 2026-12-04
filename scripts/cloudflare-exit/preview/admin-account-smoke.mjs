import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const request = (path, init) =>
  fetch(origin + path, { ...init, signal: AbortSignal.timeout(25_000) });

async function session(email) {
  const legacy = await request('/__preview/supabase/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'PreviewOnly2026!' }),
  });
  assert.equal(legacy.status, 200);
  const { access_token, user } = await legacy.json();
  const bridge = await request('/api/auth/bridge', {
    method: 'POST',
    headers: { origin, authorization: 'Bearer ' + access_token },
  });
  assert.equal(bridge.status, 204);
  const cookie = bridge.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ');
  assert.ok(cookie);
  return { cookie, user, authorization: 'Bearer ' + access_token };
}

const [admin, standard] = await Promise.all([
  session('preview-admin@example.test'),
  session('preview-signup@example.test'),
]);
const statsPath = '/api/admin/stats';
assert.equal((await request(statsPath, { headers: { 'X-User-Id': admin.user.id } })).status, 401);
assert.equal(
  (await request(statsPath, { headers: { cookie: standard.cookie, 'X-User-Id': admin.user.id } }))
    .status,
  403
);
const statsReply = await request(statsPath, { headers: { cookie: admin.cookie } });
assert.equal(statsReply.status, 200);
assert.equal(statsReply.headers.get('cache-control'), 'private, no-store');
const stats = (await statsReply.json()).data;
assert.ok(stats.totalUsers >= 6 && stats.totalCreditsUsed > 0);
assert.deepEqual(
  (await (await request(statsPath, { headers: { authorization: admin.authorization } })).json())
    .data,
  stats
);

const matchingProfiles = [];
for (let page = 1; page <= Math.ceil(stats.totalUsers / 100); page++) {
  const list = await request('/api/admin/users?limit=100&search=preview-signup&page=' + page, {
    headers: { cookie: admin.cookie },
  });
  assert.equal(list.status, 200);
  const { users, total } = (await list.json()).data;
  assert.equal(total, stats.totalUsers);
  matchingProfiles.push(...users);
}
assert.ok(
  matchingProfiles.some(
    profile => profile.id === standard.user.id && profile.email === standard.user.email
  )
);
const detail = await request('/api/admin/users/' + standard.user.id, {
  headers: { cookie: admin.cookie },
});
assert.equal(detail.status, 200);
const { profile, recentTransactions } = (await detail.json()).data;
assert.equal(profile.email, standard.user.email);
assert.equal(profile.subscription_credits_balance, 4);
assert.ok(recentTransactions.every(row => row.user_id === standard.user.id));
const absentSubscription = await request('/api/admin/subscription?userId=' + standard.user.id, {
  headers: { cookie: admin.cookie },
});
assert.equal(absentSubscription.status, 200);
assert.deepEqual((await absentSubscription.json()).data, {
  subscription: null,
  stripeSubscription: null,
});

const image = await readFile(
  new URL('../../../public/before-after/women-after.webp', import.meta.url)
);
const analyze = (cookie, requestOrigin = origin) =>
  request('/api/analyze-image', {
    method: 'POST',
    headers: { cookie, origin: requestOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ imageData: image.toString('base64'), mimeType: 'image/webp' }),
  });
assert.equal((await analyze(admin.cookie, 'https://foreign.example.test')).status, 403);
assert.equal((await analyze(standard.cookie)).status, 403);
const paidAnalysis = await analyze(admin.cookie);
assert.equal(paidAnalysis.status, 200, await paidAnalysis.clone().text());
const analysis = await paidAnalysis.json();
assert.equal(analysis.provider, 'fallback');
assert.ok(analysis.recommendation.model);

const adjustmentPath = '/api/admin/credits/adjust';
const adjustmentUser = '68333333-3333-4333-8333-333333333333';
const adjustmentDetail = '/api/admin/users/' + adjustmentUser;
const reason = 'Preview credit adjustment ' + randomUUID();
const adjust = (newBalance, expectedBalance, headers = {}, userId = adjustmentUser) =>
  request(adjustmentPath, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ userId, newBalance, expectedBalance, reason }),
  });
const adminCookie = { cookie: admin.cookie };
assert.equal((await adjust(15, 12)).status, 401);
assert.equal(
  (await adjust(15, 12, { cookie: standard.cookie, 'X-User-Id': admin.user.id })).status,
  403
);
assert.equal(
  (await adjust(15, 12, { ...adminCookie, origin: 'https://foreign.example.test' })).status,
  403
);
assert.equal((await adjust(15, 12, adminCookie, standard.user.id)).status, 400);

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const [name, value] = admin.cookie.split(';')[0].split(/=(.*)/s);
  await page.context().addCookies([{ name, value, url: origin, secure: true, httpOnly: true }]);
  const dashboardStats = page.waitForResponse(
    response => new URL(response.url()).pathname === statsPath && response.status() === 200
  );
  await page.goto(origin + '/dashboard/admin');
  await dashboardStats;
  await page.getByText('Total Users', { exact: true }).waitFor({ state: 'visible' });

  await page.goto(origin + '/dashboard/admin/users/' + adjustmentUser);
  await page.getByRole('button', { name: 'Adjust Credits', exact: true }).click();
  const form = page.locator('form').filter({ has: page.getByRole('spinbutton') });
  await form.getByRole('spinbutton').fill('3');
  await form.getByRole('textbox').fill(reason);
  await form.getByText('Current: 12 → New: 15').waitFor({ state: 'visible' });
  const browserWrite = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === adjustmentPath && response.request().method() === 'POST'
  );
  await form.getByRole('button', { name: 'Adjust Credits', exact: true }).click();
  const write = await browserWrite;
  assert.equal(write.status(), 200);
  const afterBrowserWrite = await request(adjustmentDetail, { headers: adminCookie });
  assert.equal(afterBrowserWrite.status, 200);
  assert.equal((await afterBrowserWrite.json()).data.profile.purchased_credits_balance, 10);
} finally {
  await browser.close();
}
const competing = await Promise.all([adjust(20, 15, adminCookie), adjust(25, 15, adminCookie)]);
assert.deepEqual(competing.map(response => response.status).sort(), [200, 409]);
const updatedTotal = competing[0].ok ? 20 : 25;
assert.equal((await adjust(updatedTotal, 15, adminCookie)).status, 200);
assert.equal((await adjust(4, updatedTotal, adminCookie)).status, 409);
assert.equal((await adjust(12, updatedTotal, { authorization: admin.authorization })).status, 200);

const adjusted = await request(adjustmentDetail, { headers: adminCookie });
assert.equal(adjusted.status, 200);
const restored = (await adjusted.json()).data;
assert.equal(restored.profile.subscription_credits_balance, 5);
assert.equal(restored.profile.purchased_credits_balance, 7);
const adjustments = restored.recentTransactions.filter(row => row.description?.includes(reason));
assert.deepEqual(
  adjustments.map(row => row.amount).sort((a, b) => a - b),
  [12 - updatedTotal, 3, updatedTotal - 15]
);
assert.equal(adjustments.filter(row => row.type === 'bonus').length, 2);
assert.equal(adjustments.filter(row => row.type === 'clawback').length, 1);
assert.ok(adjustments.every(row => row.reference_id?.startsWith('admin_' + admin.user.id + '_')));

console.log(
  JSON.stringify({
    stats,
    matchingUsers: matchingProfiles.length,
    analysisProvider: analysis.provider,
    model: analysis.recommendation.model,
    adminCreditAdjustments: adjustments.length,
    restoredPools: [5, 7],
  })
);
