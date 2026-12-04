import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const secret = (await readFile(process.argv[2], 'utf8')).trim();
const request = (query, key = secret) =>
  fetch(origin + '/api/cron/email-lifecycle?' + query, {
    method: 'POST',
    headers: { 'x-cron-secret': key },
    signal: AbortSignal.timeout(25_000),
  });
assert.equal((await request('drainOnly=true', 'invalid')).status, 401);
assert.equal((await request('', 'invalid')).status, 401);
const dry = await request('drainOnly=true&dryRun=true');
assert.equal(dry.status, 200);
const preview = await dry.json();
assert.equal(preview.queued, 1);
assert.equal(preview.skipped, 1);
assert.equal(preview.sent, 0);

const concurrent = await Promise.all(
  Array.from({ length: 4 }, () => request('drainOnly=true&scanLimit=10&sendLimit=1'))
);
for (const run of concurrent) assert.equal(run.status, 200, await run.clone().text());
const runs = await Promise.all(concurrent.map(run => run.json()));
assert.equal(
  runs.reduce((total, run) => total + run.sent, 0),
  1
);
assert.equal(
  runs.reduce((total, run) => total + run.failed, 0),
  0
);
const repeated = await request('drainOnly=true');
assert.equal(repeated.status, 200);
const remaining = await repeated.json();
assert.equal(remaining.sent, 0);
assert.equal(remaining.eligiblePending, 0);
console.log(
  'Concurrent preview cron requests delivered one synthetic message and left the interrupted submission held.'
);
