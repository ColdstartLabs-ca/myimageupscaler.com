import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const { email, password, userId } = JSON.parse(await readFile(process.argv[2], 'utf8'));
const auth = (path, init) =>
  fetch(origin + '/api/auth' + path, { ...init, signal: AbortSignal.timeout(25_000) });
const signin = (value, source = origin) =>
  auth('/sign-in/email', {
    method: 'POST',
    headers: { origin: source, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: value }),
  });

assert.equal((await signin(password, 'https://another.example.test')).status, 403);
assert.equal((await signin(password + '-incorrect')).status, 401);
const signedIn = await signin(password);
assert.equal(signedIn.status, 200, await signedIn.clone().text());
assert.equal(signedIn.headers.get('cache-control'), 'private, no-store');
const sessionCookies = signedIn.headers.getSetCookie();
assert.ok(sessionCookies.some(cookie => /HttpOnly/i.test(cookie) && /Secure/i.test(cookie)));
const cookie = sessionCookies.map(value => value.split(';')[0]).join('; ');
const result = await signedIn.json();
assert.equal(result.user.id, userId);
assert.equal(result.token, undefined);

const session = async headers => {
  const response = await auth('/get-session', { headers });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  return response.json();
};
assert.equal(await session({ 'x-user-id': userId }), null);
assert.equal(await session({ cookie: cookie + 'invalid' }), null);
const present = await session({ cookie, 'x-user-id': crypto.randomUUID() });
assert.equal(present.user.id, userId);
assert.equal(present.session.userId, userId);
assert.equal(present.session.token, undefined);
const signOut = source =>
  auth('/sign-out', { method: 'POST', headers: { cookie, origin: source } });
assert.equal((await signOut('https://another.example.test')).status, 403);
assert.equal((await signOut(origin)).status, 200);
assert.equal(await session({ cookie }), null);
assert.equal((await signin(password)).status, 200);
console.log(
  JSON.stringify({ userId, preservedUuid: true, revokedSession: true, scryptSignIn: true })
);
