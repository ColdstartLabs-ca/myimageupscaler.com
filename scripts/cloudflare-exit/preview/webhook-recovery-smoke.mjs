import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const secret = (await readFile(process.argv[2], 'utf8')).trim();
const endpoint =
  'https://miu-supabase-exit-preview.jfurtado141.workers.dev/api/cron/recover-webhooks';
const run = headers =>
  fetch(endpoint, { method: 'POST', headers, signal: AbortSignal.timeout(30_000) });

assert.equal((await run()).status, 401);
assert.equal((await run({ 'x-cron-secret': 'invalid' })).status, 401);
const headers = { 'x-cron-secret': secret };
const responses = await Promise.all(Array.from({ length: 3 }, () => run(headers)));
for (const response of responses) assert.equal(response.status, 200, await response.clone().text());
const runs = await Promise.all(responses.map(response => response.json()));
assert.ok(runs.every(result => result.success === true));
assert.ok(runs.reduce((count, result) => count + result.processed, 0) >= 4);
assert.equal(
  runs.reduce((count, result) => count + result.recovered, 0),
  1
);
assert.equal(
  runs.reduce((count, result) => count + result.unrecoverable, 0),
  2
);

const next = await run(headers);
assert.equal(next.status, 200, await next.clone().text());
const repeated = await next.json();
assert.equal(repeated.processed, 0);
assert.equal(repeated.recovered, 0);
console.log(JSON.stringify({ runs, repeated }));
