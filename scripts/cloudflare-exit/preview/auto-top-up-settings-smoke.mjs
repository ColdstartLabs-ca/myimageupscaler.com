import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const owner = '76333333-3333-4333-8333-333333333333';
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const request = (path, options) =>
  fetch(origin + path, { ...options, signal: AbortSignal.timeout(25_000) });

async function authority(method, args) {
  const result = await request('/__preview/credit-authority', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + operator, 'content-type': 'application/json' },
    body: JSON.stringify({ method, args }),
  });
  if (method === 'importBalances' && result.status === 409) {
    assert.equal(
      (await result.json()).error,
      'Imported balances differ from the authoritative account'
    );
    return;
  }
  assert.equal(result.status, 200);
}

await authority('importBalances', [owner, 0, 0]);
await authority('addPurchasedCredits', [
  owner,
  50,
  'pi_preview_auto_top_up_prior_purchase',
  'Credit pack purchase - small - preview',
]);
await authority('flush', []);

async function signIn(email) {
  const login = await request('/__preview/supabase/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'PreviewOnly2026!' }),
  });
  assert.equal(login.status, 200);
  const { access_token } = await login.json();
  const bridge = await request('/api/auth/bridge', {
    method: 'POST',
    headers: { origin, authorization: 'Bearer ' + access_token },
  });
  assert.equal(bridge.status, 204);
  return bridge.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ');
}

const [cookie, neighbor] = await Promise.all([
  signIn('preview-auto-top-up@example.test'),
  signIn('preview@example.test'),
]);
const path = '/api/auto-top-up/settings';
assert.equal((await request(path)).status, 401);
const other = await request(path, { headers: { cookie: neighbor, 'x-user-id': owner } });
assert.equal(other.status, 200);
assert.equal((await other.json()).data, null);
const active = await request(path, { headers: { cookie } });
assert.equal(active.status, 200);
const settings = await active.json();
assert.equal(settings.data.enabled, true);
assert.equal(settings.data.threshold_credits, 3);
assert.equal(settings.repeatPackKey, 'small');
assert.equal(settings.autoTopUpEligible, true);

const disable = (headers = {}) =>
  request(path, {
    method: 'PUT',
    headers: { cookie, origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ enabled: false }),
  });
assert.equal((await disable({ origin: 'https://foreign.example.test' })).status, 403);

const browser = await chromium.launch({ headless: true });
try {
  const now = await browser.newPage();
  const cookies = cookie.split('; ').map(pair => {
    const i = pair.indexOf('=');
    return {
      name: pair.slice(0, i),
      value: pair.slice(i + 1),
      url: origin,
      secure: true,
      httpOnly: true,
    };
  });
  await now.context().addCookies(cookies);
  await now.goto(origin + '/dashboard/billing');
  const button = now.getByRole('button', { name: 'Disable auto top-up' });
  await button.waitFor();
  const pending = now.waitForResponse(
    response => new URL(response.url()).pathname === path && response.request().method() === 'PUT'
  );
  await button.click();
  const result = await pending;
  assert.equal(result.status(), 200, await result.text());
  await now.getByText('Disabled', { exact: true }).waitFor();
} finally {
  await browser.close();
}

const repeated = await disable();
assert.equal(repeated.status, 200);
assert.deepEqual((await repeated.json()).data, { enabled: false, pending_enabled: false });
console.log(
  'Native auto top-up owner, repeat purchase, crossover denial, Chromium disable and replay passed.'
);
