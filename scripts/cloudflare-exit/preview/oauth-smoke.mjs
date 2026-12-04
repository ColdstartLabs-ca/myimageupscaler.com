import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { identities, fixtureEmail, fixtureCredentials } from './oauth-fixture.mjs';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const signIn = '/api/auth/sign-in/social';
const returnTo = '/dashboard?previewOAuth=1';

for (const identity of Object.values(identities)) {
  const response = await fetch(origin + '/__preview/credit-authority', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + operator, 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'importBalances', args: [identity.id, 0, 5] }),
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 200, await response.clone().text());
}

const browser = await chromium.launch();
const start = (context, provider, path = returnTo, from = origin) =>
  context.request.post(origin + signIn, {
    headers: { origin: from },
    data: { provider, returnTo: path },
  });
const authorization = async (context, provider) => {
  const response = await start(context, provider);
  assert.equal(response.status(), 200, await response.text());
  const url = new URL((await response.json()).url);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), fixtureCredentials(provider)[0]);
  assert.equal(url.searchParams.get('redirect_uri'), origin + '/api/auth/callback/' + provider);
  assert.ok(url.searchParams.get('state'));
  if (provider !== 'facebook') assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  return url;
};
const callback = (
  provider,
  authorizationURL,
  variant,
  state = authorizationURL.searchParams.get('state'),
  suffix = ''
) => {
  const params = new URLSearchParams({
    state,
    code: [variant, authorizationURL.searchParams.get('code_challenge') ?? '', suffix].join('.'),
  });
  return origin + '/api/auth/callback/' + provider + '?' + params;
};
try {
  const clean = await browser.newContext();
  assert.equal(
    (await start(clean, 'google', returnTo, 'https://foreign.example.test')).status(),
    403
  );
  assert.equal((await start(clean, 'google', '//foreign.example.test')).status(), 400);
  assert.equal((await start(clean, 'unknown')).status(), 404);
  const google = await authorization(clean, 'google');
  const poisoned = await clean.request.get(
    callback('google', google, 'fixture-allow', 'tampered'),
    { maxRedirects: 0 }
  );
  assert.ok(poisoned.status() >= 300 && poisoned.status() < 400);
  assert.equal((await clean.request.get(origin + '/api/me')).status(), 401);
  const wrongSubject = await authorization(clean, 'google');
  const denied = await clean.request.get(
    callback('google', wrongSubject, 'fixture-wrong-subject'),
    { maxRedirects: 0 }
  );
  assert.equal(new URL(denied.headers().location).searchParams.get('error'), 'account_not_linked');
  assert.equal((await clean.request.get(origin + '/api/me')).status(), 401);

  const complete = Object.keys(identities).map(async provider => {
    const context = await browser.newContext();
    const url = await authorization(context, provider);
    const linked = await context.request.get(callback(provider, url, 'fixture-allow'), {
      maxRedirects: 0,
    });
    assert.equal(linked.status(), 302, await linked.text());
    assert.equal(linked.headers().location, origin + returnTo);
    const cookies = await context.cookies();
    assert.ok(
      cookies.some(
        cookie =>
          cookie.name === '__Secure-better-auth.session_token' && cookie.httpOnly && cookie.secure
      )
    );
    const account = await context.request.get(origin + '/api/me');
    assert.equal(account.status(), 200);
    const { userId, email, profile } = await account.json();
    assert.equal(userId, identities[provider].id);
    assert.equal(email, fixtureEmail(provider));
    assert.equal(profile.purchased_credits_balance, 5);
    const replay = await context.request.get(callback(provider, url, 'fixture-allow'), {
      maxRedirects: 0,
    });
    assert.notEqual(replay.headers().location, origin + returnTo);
    const page = await context.newPage();
    const dashboard = await page.goto(origin + returnTo);
    assert.equal(dashboard.status(), 200);
    assert.equal(new URL(page.url()).pathname, '/dashboard');
    return provider;
  });
  const authenticated = await Promise.all(complete);
  const signupAttempt = async (marker, suffix) => {
    const context = await browser.newContext();
    const url = await authorization(context, 'google');
    const redirect = await context.request.get(callback('google', url, marker, undefined, suffix), {
      maxRedirects: 0,
    });
    const account = await context.request.get(origin + '/api/me');
    return { redirect, account };
  };
  const suffix = randomUUID().replaceAll('-', '');
  const unverified = await signupAttempt('fixture-unverified', suffix);
  assert.ok(unverified.redirect.headers().location.includes('authError=oauth'));
  assert.equal(unverified.account.status(), 401);
  const first = await signupAttempt('fixture-new', suffix);
  assert.equal(first.redirect.headers().location, origin + returnTo);
  assert.equal(first.account.status(), 200);
  const created = await first.account.json();
  assert.match(created.userId, /^[a-f0-9-]{36}$/);
  assert.equal(created.email, `preview-oauth-fixture-new-${suffix}@example.test`);
  assert.equal(created.profile.purchased_credits_balance, 0);
  assert.equal(created.profile.subscription_credits_balance, 0);
  const repeat = await signupAttempt('fixture-new', suffix);
  assert.equal(repeat.redirect.headers().location, origin + returnTo);
  assert.equal(repeat.account.status(), 200);
  assert.equal((await repeat.account.json()).userId, created.userId);
  const page = await browser.newPage();
  const browserSuffix = randomUUID().replaceAll('-', '');
  await page.route('https://accounts.google.com/o/oauth2/v2/auth?**', route =>
    route.fulfill({
      status: 302,
      headers: {
        location: callback(
          'google',
          new URL(route.request().url()),
          'fixture-new',
          undefined,
          browserSuffix
        ),
      },
    })
  );
  await page.goto(origin);
  await page
    .getByRole('button', { name: /^sign in$/i })
    .filter({ visible: true })
    .first()
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Continue with Google' }).click();
  await page.waitForURL('**/dashboard', { timeout: 15_000 });
  await page.getByText('5', { exact: true }).filter({ visible: true }).first().waitFor({
    state: 'visible',
    timeout: 10_000,
  });
  const browserAccount = await page.request.get(origin + '/api/me');
  assert.equal(browserAccount.status(), 200);
  const signedIn = await browserAccount.json();
  assert.equal(signedIn.email, `preview-oauth-fixture-new-${browserSuffix}@example.test`);
  assert.equal(signedIn.profile.subscription_credits_balance, 5);
  assert.equal(signedIn.canChangePassword, false);
  const setupReplay = await page.request.post(origin + '/api/users/setup', {
    headers: { origin },
    data: {},
  });
  assert.equal(setupReplay.status(), 200);
  const setupResult = await setupReplay.json();
  assert.equal(setupResult.setupStatus, 'complete');
  assert.notEqual(setupResult.accountCreated, true);
  const credited = await (await page.request.get(origin + '/api/me')).json();
  assert.equal(credited.profile.subscription_credits_balance, 5);
  await page.goto(origin + '/dashboard/settings');
  await page
    .locator('input[type=email][value="' + signedIn.email + '"]')
    .waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('button', { name: /^change password$/i }).count(), 0);
  console.log(
    JSON.stringify({
      authenticated,
      verifiedSignup: true,
      unverifiedRejected: true,
      browserSignupCredits: 5,
    })
  );
} finally {
  await browser.close();
}
