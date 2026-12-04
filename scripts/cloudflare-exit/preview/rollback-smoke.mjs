import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const operator = (await readFile(process.argv[2], 'utf8')).trim();
const call = (body, bearer = operator) =>
  fetch(origin + '/__preview/rollback-drill', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
  });

assert.equal((await call({}, '')).status, 401);
assert.equal((await call({})).status, 400);
const started = performance.now();
for (const scenario of ['pre-write', 'confirmed', 'ambiguous']) {
  const base = { id: randomUUID(), scenario };
  const prepared = await call({ ...base, step: 'prepare' });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  assert.equal((await prepared.json()).authority, 'cloudflare');
  const begin = await call({ ...base, step: 'begin' });
  assert.equal(begin.status, 200, await begin.clone().text());
  const { decision, state } = await begin.json();
  assert.equal(state.fenced, true);
  assert.equal(decision.action, scenario === 'pre-write' ? 'reopen_supabase' : 'recover_forward');
  assert.equal(decision.unsettled, scenario === 'ambiguous' ? 1 : 0);
  assert.equal(Boolean(decision.firstCloudflareWrite), scenario === 'confirmed');

  const resumed = await call({ ...base, step: 'begin' });
  assert.equal(resumed.status, 200);
  assert.deepEqual((await resumed.json()).decision, decision);
  const opened = await call({ ...base, step: 'reopen' });
  if (scenario === 'pre-write') {
    assert.equal(opened.status, 200);
    const state = await opened.json();
    assert.equal(state.authority, 'supabase');
    assert.equal(state.epoch, 3);
    const later = await call({ ...base, step: 'begin' });
    assert.deepEqual(await later.json(), { decision, state });
  } else {
    assert.equal(opened.status, 409);
    const fenced = await call({ ...base, step: 'begin' });
    assert.equal((await fenced.json()).state.fenced, true);
  }
}
console.log(
  JSON.stringify({ decisions: 3, resumes: 3, elapsedMs: Math.round(performance.now() - started) })
);
