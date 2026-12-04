import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accounts, hobby, pro } from './subscription-plan-change-fixture.mjs';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const path = '/api/subscription/change';
const [operatorFile] = process.argv.slice(2);
const operator = (await readFile(operatorFile, 'utf8')).trim();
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
  const cookie = bridge.headers.getSetCookie()[0]?.split(';')[0];
  assert.ok(cookie);
  return { id: user.id, cookie };
}

async function readAccount(cookie) {
  const response = await fetch(origin + '/api/me', {
    headers: { cookie },
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

const [down, up, outsider] = await Promise.all([
  session('preview-change-downgrade@example.test'),
  session('preview-change-upgrade@example.test'),
  session('preview@example.test'),
]);
assert.equal(down.id, accounts.downgrade);
assert.equal(up.id, accounts.upgrade);

const toHobby = { targetPriceId: hobby };
const toPro = { targetPriceId: pro };
assert.equal((await send(path, toHobby)).status, 401);
assert.equal(
  (await send(path, toHobby, { cookie: down.cookie, origin: 'https://foreign.example.test' }))
    .status,
  403
);
const unauthorized = await send(path, toHobby, { cookie: outsider.cookie, 'X-User-Id': down.id });
assert.equal(unauthorized.status, 400);
assert.equal((await unauthorized.json()).error.code, 'NO_ACTIVE_SUBSCRIPTION');

for (const [id, subscription, purchased] of [
  [down.id, 20, 5],
  [up.id, 15, 3],
]) {
  const seeded = await send(
    '/__preview/credit-authority',
    {
      method: 'importBalances',
      args: [id, subscription, purchased],
    },
    { authorization: 'Bearer ' + operator }
  );
  assert.equal(seeded.status, 200, await seeded.clone().text());
}

for (let n = 0; n < 2; n++) {
  const response = await send(path, toHobby, { cookie: down.cookie });
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual((await response.json()).data, {
    subscription_id: 'sub_preview_change_downgrade',
    schedule_id: 'sub_sched_preview_change_downgrade',
    status: 'scheduled',
    current_price_id: pro,
    scheduled_price_id: hobby,
    effective_immediately: false,
    effective_date: '2027-01-04T08:00:00.000Z',
  });
}
const scheduled = await readAccount(down.cookie);
assert.equal(scheduled.profile.subscription_tier, 'pro');
assert.equal(scheduled.profile.subscription_credits_balance, 20);
assert.equal(scheduled.profile.purchased_credits_balance, 5);
assert.equal(scheduled.subscription.scheduled_price_id, hobby);

const candidates = await Promise.all(
  Array.from({ length: 4 }, () =>
    send(path, toPro, { cookie: up.cookie }).then(async response => ({
      status: response.status,
      body: await response.json(),
    }))
  )
);
assert.equal(
  candidates.filter(result => result.status === 200).length,
  1,
  JSON.stringify(candidates)
);
assert.ok(
  candidates.every(
    result =>
      result.status === 200 ||
      ['PLAN_CHANGE_CONFLICT', 'SAME_PLAN'].includes(result.body.error.code)
  )
);
const changed = candidates.find(result => result.status === 200).body.data;
assert.equal(changed.effective_immediately, true);
assert.equal(changed.new_price_id, pro);
const upgraded = await readAccount(up.cookie);
assert.equal(upgraded.profile.subscription_tier, 'pro');
assert.equal(upgraded.profile.subscription_credits_balance, 815);
assert.equal(upgraded.profile.purchased_credits_balance, 3);
assert.equal(upgraded.subscription.scheduled_price_id, null);
const replay = await send(path, toPro, { cookie: up.cookie });
assert.equal(replay.status, 400);
assert.equal((await replay.json()).error.code, 'SAME_PLAN');
console.log(
  'Owned downgrade and upgrade, four competing upgrades, balance preservation, replay and request isolation passed.'
);
