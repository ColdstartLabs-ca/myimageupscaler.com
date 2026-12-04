import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const email = 'preview-native-' + randomUUID() + '@example.test';
const password = randomUUID() + '!2aA';
const post = (path, body, headers = {}) =>
  fetch(origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });

const signup = await post('/api/auth/sign-up/email', { name: 'Preview recovery', email, password });
assert.equal(signup.status, 200);
let link;
for (let attempt = 0; attempt < 10; attempt++) {
  const mail = await fetch(
    origin + '/__preview/verification-mail?email=' + encodeURIComponent(email),
    {
      headers: { authorization: 'Bearer ' + operator },
      signal: AbortSignal.timeout(8_000),
    }
  );
  if (mail.ok) {
    link = await mail.text();
    break;
  }
  assert.equal(mail.status, 404);
  await delay(300);
}
assert.ok(link, 'Preview verification email was not captured');
const token = new URLSearchParams(new URL(link).hash.slice(1)).get('native');
assert.ok(token);
const verified = await post('/api/auth/verify-email', { token });
assert.equal(verified.status, 200);
const signin = await post('/api/auth/sign-in/email', { email, password });
assert.equal(signin.status, 200);
const session = signin.headers
  .getSetCookie()
  .find(value => value.includes('better-auth.session_token='));
assert.ok(session);
const cookie = session.split(';')[0];
const { user } = await signin.json();
assert.equal(user.email, email);

const preferences = await fetch(origin + '/api/email/preferences', { headers: { cookie } });
assert.equal(preferences.status, 200);
assert.equal((await preferences.json()).data.marketing_emails, true);

const initial = {
  eventName: 'checkout_opened',
  sessionId: 'session_' + randomUUID(),
  properties: { priceId: 'price_fixture' },
};
const wrongOwner = {
  ...initial,
  properties: { ...initial.properties, userId: '730a0000-0000-4000-8000-000000000001' },
};
assert.equal(
  (await post('/api/analytics/event', wrongOwner, { cookie, origin: 'https://other.example.test' }))
    .status,
  403
);
const attempts = await Promise.all(
  Array.from({ length: 3 }, () =>
    post('/api/analytics/event', wrongOwner, { cookie, 'x-user-id': wrongOwner.properties.userId })
  )
);
for (const result of attempts) assert.equal(result.status, 200);

const prefer = await fetch(origin + '/api/email/preferences', {
  method: 'PATCH',
  headers: { cookie, origin, 'content-type': 'application/json' },
  body: JSON.stringify({ marketing_emails: false }),
});
assert.equal(prefer.status, 200);
const optedOut = await post(
  '/api/analytics/event',
  { eventName: 'upgrade_prompt_clicked', sessionId: 'session_' + randomUUID() },
  { cookie }
);
assert.equal(optedOut.status, 200);
const anonymous = await post('/api/analytics/event', {
  eventName: 'checkout_opened',
  sessionId: 'session_' + randomUUID(),
  properties: { userId: user.id },
});
assert.equal(anonymous.status, 200);

console.log(
  JSON.stringify({ userId: user.id, sourceId: initial.sessionId, concurrent: attempts.length })
);
