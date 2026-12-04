import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const secret = (await readFile(process.argv[2], 'utf8')).trim();
const run = (dryRun, token = secret) =>
  fetch(origin + '/api/cron/database-retention?batchSize=1&dryRun=' + dryRun, {
    method: 'POST',
    headers: { 'x-cron-secret': token },
    signal: AbortSignal.timeout(20_000),
  });
let guard;
for (let attempt = 0; attempt < 10; attempt++) {
  guard = await run(true, 'wrong');
  if (guard.status !== 405) break;
  await delay(1_000);
}
assert.equal(guard?.status, 401);

async function inspect(response) {
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.batchSize, 1);
  return body;
}
const dry = await inspect(await run(true));
assert.equal(dry.dryRun, true);
assert.equal(dry.totalCandidates, 5);
assert.equal(dry.totalDeleted, 0);
assert.ok(dry.policies.every(policy => policy.candidates === 1 && policy.deleted === 0));
const writes = await Promise.all(Array.from({ length: 4 }, async () => inspect(await run(false))));
const counted = writes.reduce((total, result) => total + result.totalDeleted, 0);
assert.equal(counted, 5);
assert.ok(writes.every(result => result.dryRun === false));
const after = await inspect(await run(true));
assert.equal(after.totalCandidates, 0);
console.log(
  JSON.stringify({
    dryRunCandidates: dry.totalCandidates,
    boundedConcurrentDeletes: counted,
    remainingCandidates: after.totalCandidates,
  })
);
