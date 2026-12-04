import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const secret = (await readFile(process.argv[2], 'utf8')).trim();
const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const run = (headers = {}) =>
  fetch(origin + '/api/cron/check-expirations', {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(25_000),
  });
assert.equal((await run()).status, 401);
assert.equal((await run({ 'x-cron-secret': 'invalid' })).status, 401);
const headers = { 'x-cron-secret': secret };
const first = await run(headers);
assert.equal(first.status, 200);
const result = await first.json();
assert.equal(result.success, true);
assert.ok(result.processed >= 3);
assert.equal(result.fixed, 2);
assert.equal(result.hasMore, false);

const retry = await run(headers);
assert.equal(retry.status, 200);
const replay = await retry.json();
assert.equal(replay.fixed, 0);
assert.equal(replay.processed, result.processed - 2);
console.log(JSON.stringify({ first: result, retry: replay }, null, 2));
