import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const email = 'preview@example.test';
const password = 'PreviewOnly2026!';
const image = '/api/gallery/thumb/aaaabbbb-cccc-4ddd-8eee-ffffffffffff';

const fetchPreview = (path, options = {}) =>
  fetch(origin + path, { ...options, signal: AbortSignal.timeout(25_000) });
const auth = session => ({ authorization: 'Bearer ' + session.access_token });

async function signIn(address) {
  const response = await fetchPreview('/__preview/supabase/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: address, password }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

const [owner, other] = await Promise.all([signIn(email), signIn('preview-alt@example.test')]);
const [homepage, unauthorized, ownAccount, altAccount, forged, ownImage, foreignImage] =
  await Promise.all([
    fetchPreview('/'),
    fetchPreview('/api/me'),
    fetchPreview('/api/me', { headers: auth(owner) }),
    fetchPreview('/api/me', { headers: auth(other) }),
    fetchPreview('/api/me', { headers: { ...auth(owner), 'X-User-Id': other.user.id } }),
    fetchPreview(image, { headers: auth(owner) }),
    fetchPreview(image, { headers: auth(other) }),
  ]);
assert.equal(homepage.status, 200);
assert.equal(homepage.headers.get('x-robots-tag'), 'noindex, nofollow');
assert.equal(unauthorized.status, 401);
assert.equal(ownAccount.status, 200);
const own = await ownAccount.json();
assert.equal(own.userId, owner.user.id);
assert.equal(own.profile.subscription_credits_balance + own.profile.purchased_credits_balance, 65);
assert.equal(own.subscription, null);
assert.equal(altAccount.status, 200);
const alternate = await altAccount.json();
assert.equal(alternate.userId, other.user.id);
assert.equal(alternate.profile.purchased_credits_balance, 8);
assert.equal(alternate.subscription.id, 'sub_preview_trial');
assert.equal(alternate.subscription.cancel_at_period_end, true);
assert.equal(forged.status, 200);
assert.equal((await forged.json()).userId, owner.user.id);
assert.equal(ownImage.status, 200);
assert.equal(ownImage.headers.get('content-type'), 'image/webp');
assert.equal(ownImage.headers.get('cache-control'), 'private, no-store');
assert.deepEqual(
  Buffer.from(await ownImage.arrayBuffer()),
  await readFile(new URL('../../../public/before-after/women-after.webp', import.meta.url))
);
assert.equal(foreignImage.status, 403);

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const directReads = [];
  const errors = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.includes('/rest/v1/')) directReads.push(request.url());
  });
  page.on('pageerror', error => errors.push(error.message));

  await page.goto(origin);
  await page
    .getByRole('button', { name: /^sign in$/i })
    .filter({ visible: true })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[type=email]').fill(email);
  await dialog.locator('input[type=password]').fill(password);
  const accountRead = page.waitForResponse(
    response => new URL(response.url()).pathname === '/api/me' && response.status() === 200
  );
  const nativeBridge = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === '/api/auth/bridge' && response.status() === 204,
    { timeout: 15000 }
  );
  await dialog.getByRole('button', { name: /^sign in$/i }).click();
  await accountRead;
  await nativeBridge;
  await page.waitForURL('**/dashboard');
  await page.waitForFunction(() =>
    [...document.images].some(
      image =>
        new URL(image.currentSrc || image.src, location.origin).pathname ===
          '/logo/horizontal-logo-compact.png' && image.naturalWidth > 0
    )
  );
  await page
    .getByText('65', { exact: true })
    .filter({ visible: true })
    .first()
    .waitFor({ state: 'visible' });
  assert.deepEqual(directReads, []);
  assert.deepEqual(errors, []);
  const nativeSession = (await page.context().cookies()).find(cookie =>
    cookie.name.endsWith('better-auth.session_token')
  );
  assert.ok(nativeSession?.secure && nativeSession.httpOnly);
  assert.equal((await page.request.get(origin + '/api/me')).status(), 200);
  const recoverCookie = nativeSession.name + '=' + nativeSession.value;
  const nativeOnly = { headers: { cookie: recoverCookie }, redirect: 'manual' };
  const nativeProfile = await fetchPreview('/api/me', {
    headers: { cookie: recoverCookie, 'x-user-email': other.user.email },
  });
  assert.equal(nativeProfile.status, 200);
  assert.equal((await nativeProfile.json()).email, email);
  const nativeModels = await fetchPreview('/api/models', {
    headers: { cookie: recoverCookie, 'X-User-Id': other.user.id },
  });
  const bearerModels = await fetchPreview('/api/models', { headers: auth(owner) });
  assert.equal(nativeModels.status, 200);
  assert.equal(bearerModels.status, 200);
  const nativeEntitlement = await nativeModels.json();
  assert.equal(nativeEntitlement.userTier, 'hobby');
  assert.deepEqual(nativeEntitlement, await bearerModels.json());
  assert.equal((await fetchPreview('/api/models')).status, 401);
  const quote = (headers, requestOrigin = origin) =>
    fetchPreview('/api/credit-estimate', {
      method: 'POST',
      headers: { ...headers, origin: requestOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        config: { scale: 2, qualityTier: 'face-restore', inputWidth: 1000, inputHeight: 1000 },
      }),
    });
  assert.equal(
    (await quote({ cookie: recoverCookie }, 'https://another.example.test')).status,
    403
  );
  const [nativeQuote, bearerQuote] = await Promise.all([
    quote({ cookie: recoverCookie }),
    quote(auth(owner)),
  ]);
  assert.equal(nativeQuote.status, 200, await nativeQuote.clone().text());
  assert.equal(bearerQuote.status, 200);
  const estimate = await nativeQuote.json();
  assert.ok(estimate.breakdown.totalCredits > 0 && estimate.canAfford);
  assert.equal(estimate.userCredits, 65);
  assert.deepEqual(estimate, await bearerQuote.json());
  console.log(
    JSON.stringify({
      modelTier: nativeEntitlement.userTier,
      quotedCredits: estimate.breakdown.totalCredits,
    })
  );

  const uploadId = randomUUID();
  const requestUpload = requestOrigin =>
    fetchPreview('/api/upscale/upload', {
      method: 'POST',
      headers: { cookie: recoverCookie, origin: requestOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        filename: 'fixture.webp',
        mimeType: 'image/webp',
        sizeBytes: 1024,
        jobId: uploadId,
      }),
    });
  assert.equal((await requestUpload('https://another.example.test')).status, 403);
  const grant = await requestUpload(origin);
  assert.equal(grant.status, 200);
  const { storagePath, uploadUrl } = await grant.json();
  assert.equal(storagePath, owner.user.id + '/' + uploadId + '.webp');
  const destination = new URL(uploadUrl);
  assert.equal(destination.origin, origin);
  assert.equal(destination.pathname, '/__preview/r2-upload/' + storagePath);
  assert.ok(destination.searchParams.has('signature'));
  assert.equal((await fetchPreview('/pt/dashboard', { redirect: 'manual' })).status, 307);
  assert.equal((await fetchPreview('/pt/dashboard', nativeOnly)).status, 200);
  const archivedId = 'aaaabbbb-cccc-4ddd-8eee-eeeeeeeeeeee';
  const listPath = '/api/gallery?page_size=1';
  const list = await fetchPreview(listPath, nativeOnly);
  assert.equal(list.status, 200);
  assert.equal(list.headers.get('cache-control'), 'private, no-store');
  const { data: gallery, usage } = await list.json();
  assert.equal(gallery.total, 2);
  assert.equal(gallery.has_more, true);
  assert.equal(gallery.images[0].id, archivedId);
  assert.equal(usage.current_count, 2);
  const secondPage = await fetchPreview(listPath + '&page=2', nativeOnly);
  assert.equal((await secondPage.json()).data.images[0].id, image.split('/').at(-1));
  const denied = await fetchPreview(listPath, {
    headers: { ...auth(other), 'X-User-Id': owner.user.id },
  });
  assert.deepEqual((await denied.json()).data.images, []);
  const archivedThumbnail = await fetchPreview('/api/gallery/thumb/' + archivedId, nativeOnly);
  assert.equal(archivedThumbnail.status, 200);
  assert.deepEqual(
    Buffer.from(await archivedThumbnail.arrayBuffer()),
    await readFile(new URL('../../../public/before-after/women-after.webp', import.meta.url))
  );
  const nativeThumbnail = await fetchPreview(image, nativeOnly);
  assert.equal(nativeThumbnail.status, 200);
  assert.deepEqual(
    Buffer.from(await nativeThumbnail.arrayBuffer()),
    await readFile(new URL('../../../public/before-after/women-after.webp', import.meta.url))
  );
  const nativeBrowser = await browser.newContext();
  try {
    await nativeBrowser.addCookies([nativeSession]);
    const continuation = await nativeBrowser.newPage();
    await continuation.goto(origin + '/dashboard');
    await continuation.getByText('65', { exact: true }).filter({ visible: true }).first().waitFor({
      state: 'visible',
      timeout: 10000,
    });
    assert.match(continuation.url(), /\/dashboard$/);
    await continuation.goto(origin + '/dashboard/gallery');
    await continuation.waitForFunction(() =>
      ['archived-only.webp', 'gallery.webp'].every(filename =>
        [...document.images].some(image => image.alt === filename && image.naturalWidth > 0)
      )
    );
    const archivedCard = continuation.getByTestId('gallery-image-card').filter({
      has: continuation.getByAltText('archived-only.webp'),
    });
    const savedDownload = continuation.waitForEvent('download');
    await archivedCard.getByTitle('Download', { exact: true }).click();
    const file = await savedDownload;
    assert.equal(file.suggestedFilename(), 'archived-only.webp');
    assert.deepEqual(
      await readFile(await file.path()),
      await readFile(new URL('../../../public/before-after/women-after.webp', import.meta.url))
    );
    assert.equal(
      (await nativeBrowser.cookies()).some(cookie => /sb-.*-auth-token/.test(cookie.name)),
      false
    );
  } finally {
    await nativeBrowser.close();
  }
  await page
    .getByRole('button', { name: /^sign out$/i })
    .filter({ visible: true })
    .first()
    .click();
  await page.waitForURL(origin + '/');
  assert.equal((await page.request.get(origin + '/api/me')).status(), 401);
  assert.equal((await fetchPreview('/api/me', { headers: { cookie: recoverCookie } })).status, 401);
  assert.equal((await fetchPreview(image, nativeOnly)).status, 401);
  const billingOwner = await signIn('preview-output@example.test');
  const billingContext = await browser.newContext();
  try {
    const bridge = await billingContext.request.post(origin + '/api/auth/bridge', {
      headers: { ...auth(billingOwner), origin },
      data: {},
    });
    assert.equal(bridge.status(), 204);
    assert.ok(
      !(await billingContext.cookies()).some(cookie => /sb-.*-auth-token/.test(cookie.name))
    );
    const history = '/api/credits/history';
    assert.equal(
      (await fetchPreview(history, { headers: { 'X-User-Id': billingOwner.user.id } })).status,
      401
    );
    const bearerHistory = await fetchPreview(history, { headers: auth(billingOwner) });
    assert.equal(bearerHistory.status, 200);
    const expected = (await bearerHistory.json()).data;
    assert.ok(expected.pagination.total >= 2);
    assert.ok(expected.transactions.every(row => row.user_id === billingOwner.user.id));
    for (const offset of [0, 1]) {
      const response = await billingContext.request.get(
        origin + history + '?limit=1&offset=' + offset,
        {
          headers: { 'X-User-Id': other.user.id },
        }
      );
      assert.equal(response.status(), 200);
      assert.equal(response.headers()['cache-control'], 'private, no-store');
      const { data } = await response.json();
      assert.deepEqual(data, {
        transactions: expected.transactions.slice(offset, offset + 1),
        pagination: { limit: 1, offset, total: expected.pagination.total },
      });
    }
    const boundedHistory = await billingContext.request.get(
      origin + history + '?limit=999999999&offset=-10'
    );
    assert.equal(boundedHistory.status(), 200);
    assert.deepEqual((await boundedHistory.json()).data.pagination, {
      limit: 100,
      offset: 0,
      total: expected.pagination.total,
    });
    const otherHistory = await fetchPreview(history, {
      headers: { ...auth(other), 'X-User-Id': billingOwner.user.id },
    });
    assert.equal(otherHistory.status, 200);
    assert.ok(
      (await otherHistory.json()).data.transactions.every(row => row.user_id === other.user.id)
    );

    const billingPage = await billingContext.newPage();
    const historyResponse = billingPage.waitForResponse(
      response => new URL(response.url()).pathname === history && response.status() === 200
    );
    await billingPage.goto(origin + '/dashboard/billing');
    assert.equal((await (await historyResponse).request().allHeaders()).authorization, undefined);
    await billingPage
      .getByText('Preview fixture', { exact: true })
      .first()
      .waitFor({ state: 'visible' });
    console.log(
      JSON.stringify({ billingOwner: billingOwner.user.id, historyRows: expected.pagination.total })
    );
  } finally {
    await billingContext.close();
  }
  console.log('Preview browser bridge, sign-out, account isolation and R2 object bytes passed.');
} finally {
  await browser.close();
}
