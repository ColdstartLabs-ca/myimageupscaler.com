// Proves post-cutover session continuity on the hosted preview Worker with synthetic data only.
//
// Prerequisites (operator, never printed): a random secret in a 0600 file, set on the Worker with
//   wrangler secret put SUPABASE_JWT_SECRET -c scripts/cloudflare-exit/preview/wrangler.json < FILE
// Run:  SUPABASE_JWT_SECRET_FILE=FILE CLOUDFLARE_ACCOUNT_ID=... node legacy-session-exchange-smoke.mjs
// While that secret is set the preview verifies every legacy bearer locally, so fixture-Supabase
// smokes get 401. Delete the secret when the proof is done.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const config = new URL('./wrangler.json', import.meta.url).pathname;
const secret = readFileSync(process.env.SUPABASE_JWT_SECRET_FILE, 'utf8').trim();
assert(secret.length >= 32, 'SUPABASE_JWT_SECRET_FILE must hold the secret set on the Worker');
// The synthetic legacy account the other preview smokes already use (see accounts.sql).
const user = { id: '66666666-6666-4666-8666-666666666666', email: 'preview@example.test' };

const request = (path, init = {}) =>
  fetch(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(30_000), ...init });
const sha256 = value => createHash('sha256').update(value).digest('hex');
const b64 = value => Buffer.from(value).toString('base64url');
const sign = (claims, key = secret) => {
  const input = `${b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64(JSON.stringify(claims))}`;
  return `${input}.${createHmac('sha256', key).update(input).digest('base64url')}`;
};
const claims = (sessionId, exp) => ({
  sub: user.id,
  email: user.email,
  aud: 'authenticated',
  role: 'authenticated',
  session_id: sessionId,
  iat: Math.floor(Date.now() / 1000) - 7200,
  exp,
});
const now = () => Math.floor(Date.now() / 1000);
const d1 = sql =>
  JSON.parse(
    execFileSync(
      'npx',
      ['wrangler', 'd1', 'execute', 'APP_DB', '--remote', '-c', config, '--json', '--command', sql],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    )
  )[0].results;
const jar = response =>
  response.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ');

// Fresh synthetic refresh tokens on fresh synthetic legacy sessions, stored as hashes only.
const fresh = () => ({
  token: randomUUID().replaceAll('-', '').slice(0, 12),
  sessionId: randomUUID(),
  sourceId: Date.now() * 1000 + randomInt(1000),
});
const [direct, page] = [fresh(), fresh()];
d1(
  'INSERT INTO legacy_refresh_token (token_hash, source_id, user_id, session_id, revoked) VALUES ' +
    [direct, page]
      .map(row => `('${sha256(row.token)}', ${row.sourceId}, '${user.id}', '${row.sessionId}', 0)`)
      .join(', ')
);

const results = [];
const check = (name, ok) => {
  assert.ok(ok, name);
  results.push(name);
};
try {
  // 1. Direct exchange: one success, then the spent token fails.
  const exchange = (body, headers = {}) =>
    request('/api/auth/legacy-exchange', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const first = await exchange({ refreshToken: direct.token });
  results.push(`exchange status ${first.status}`);
  assert.equal(first.status, 204, await first.clone().text());
  const cookies = first.headers.getSetCookie();
  check(
    'exchange sets an HttpOnly Secure native session cookie',
    cookies.some(c => /session_token=/.test(c) && /HttpOnly/i.test(c) && /Secure/i.test(c))
  );
  check(
    'exchange sets the readable marker cookie',
    cookies.some(c => c.startsWith('miu_native_session=1'))
  );
  check('exchange is not cached', first.headers.get('cache-control') === 'private, no-store');
  const me = await request('/api/me', { headers: { cookie: jar(first) } });
  assert.equal(me.status, 200, await me.clone().text());
  check(
    'the minted cookie reads the same account from /api/me',
    (await me.json()).userId === user.id
  );
  const replay = await exchange({ refreshToken: direct.token });
  results.push(`replay status ${replay.status}`);
  check('the spent token fails with 401', replay.status === 401);
  check(
    'an unknown token fails with 401',
    (await exchange({ refreshToken: 'nope-12chars' })).status === 401
  );
  check('a malformed body fails with 400', (await exchange({ refreshToken: 7 })).status === 400);
  check(
    'a foreign origin fails with 403',
    (await exchange({ refreshToken: page.token }, { origin: 'https://another.example.test' }))
      .status === 403
  );

  // 2. Page navigation with an expired legacy cookie: the middleware self-fetches the exchange.
  const expired = sign(claims(page.sessionId, now() - 3600));
  const legacyCookie =
    'sb-preview-auth-token=base64-' +
    b64(JSON.stringify({ access_token: expired, refresh_token: page.token }));
  const navigation = await request('/pricing', { headers: { cookie: legacyCookie } });
  results.push(`GET /pricing status ${navigation.status}`);
  assert.equal(navigation.status, 200);
  const minted = navigation.headers.getSetCookie();
  check(
    '/pricing sets the native session cookie',
    minted.some(c => /session_token=/.test(c) && /HttpOnly/i.test(c))
  );
  check(
    '/pricing expires the legacy sb-* cookie',
    minted.some(c => /^sb-preview-auth-token=; Path=\/; Max-Age=0/.test(c))
  );
  const afterNavigation = await request('/api/me', { headers: { cookie: jar(navigation) } });
  check('the page-minted cookie reads /api/me', afterNavigation.status === 200);
  const again = await request('/pricing', { headers: { cookie: legacyCookie } });
  check(
    'the same legacy cookie cannot mint a second session',
    !again.headers.getSetCookie().some(c => /session_token=/.test(c))
  );

  // 3. Unexpired synthetic JWT as a bearer: verified locally, no Supabase.
  const bearer = token => request('/api/me', { headers: { authorization: `Bearer ${token}` } });
  const live = await bearer(sign(claims(randomUUID(), now() + 600)));
  results.push(`bearer /api/me status ${live.status}`);
  assert.equal(live.status, 200, await live.clone().text());
  check('an unexpired bearer reads the account', (await live.json()).userId === user.id);
  check(
    'an expired bearer fails with 401',
    (await bearer(sign(claims(randomUUID(), now() - 5)))).status === 401
  );
  check(
    'a bearer signed with another secret fails with 401',
    (await bearer(sign(claims(randomUUID(), now() + 600), 'another-synthetic-secret'))).status ===
      401
  );
  const [header, payload, signature] = sign(claims(randomUUID(), now() + 600)).split('.');
  check(
    'a tampered signature fails with 401',
    (await bearer(`${header}.${payload}.${signature.slice(0, -2)}AA`)).status === 401
  );
  const noneHeader = b64(JSON.stringify({ alg: 'none', typ: 'JWT' }));
  check(
    'an alg none token fails with 401',
    (await bearer(`${noneHeader}.${payload}.`)).status === 401
  );

  // Both refresh tokens are spent in D1 (state 1), none is stuck in progress.
  const states = d1(
    `SELECT revoked, count(*) AS n FROM legacy_refresh_token WHERE source_id IN (${direct.sourceId}, ${page.sourceId}) GROUP BY revoked`
  );
  check(
    'both refresh tokens end spent in D1',
    states.length === 1 && states[0].revoked === 1 && states[0].n === 2
  );
} finally {
  d1(
    `DELETE FROM session WHERE legacySessionId IN ('${direct.sessionId}', '${page.sessionId}'); ` +
      `DELETE FROM legacy_refresh_token WHERE source_id IN (${direct.sourceId}, ${page.sourceId})`
  );
}
console.log(JSON.stringify({ target: origin, passed: results.length, results }, null, 2));
