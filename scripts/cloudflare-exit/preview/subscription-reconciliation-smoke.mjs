import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const [operatorPath, secretPath] = process.argv.slice(2);
const operator = (await readFile(operatorPath, 'utf8')).trim();
const secret = (await readFile(secretPath, 'utf8')).trim();
const seed = await fetch(origin + '/__preview/credit-authority', {
  method: 'POST',
  headers: { authorization: 'Bearer ' + operator, 'content-type': 'application/json' },
  body: JSON.stringify({
    method: 'importBalances',
    args: ['dc52f4b1-3fce-49c8-8f6b-e500eaa115cc', 0, 2],
  }),
  signal: AbortSignal.timeout(15_000),
});
assert.equal(seed.status, 200, await seed.clone().text());

const run = cronSecret =>
  fetch(origin + '/api/cron/reconcile', {
    method: 'POST',
    headers: cronSecret ? { 'x-cron-secret': cronSecret } : undefined,
    signal: AbortSignal.timeout(30_000),
  });
assert.equal((await run()).status, 401);
assert.equal((await run('invalid')).status, 401);
const calls = await Promise.all(Array.from({ length: 4 }, () => run(secret)));
for (const call of calls) assert.equal(call.status, 200, await call.clone().text());
const runs = await Promise.all(calls.map(call => call.json()));
const job = runs.filter(row => row.syncRunId);
assert.equal(job.length, 1, JSON.stringify(runs));
for (const [subId, action] of [
  ['sub_preview_reconciliation_drift', 'auto-fixed'],
  ['sub_preview_reconciliation_missing', 'marked-canceled'],
  ['sub_preview_reconciliation_new', 'replayed-subscription-handler'],
]) {
  assert.ok(
    job[0].issues.some(item => item.subId === subId && item.action === action),
    JSON.stringify(job)
  );
}
console.log(
  JSON.stringify({ syncRunId: job[0].syncRunId, processed: job[0].processed, fixed: job[0].fixed })
);
