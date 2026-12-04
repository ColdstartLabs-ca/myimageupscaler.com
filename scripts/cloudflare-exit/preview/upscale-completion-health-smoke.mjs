import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const secret = (await readFile(process.argv[2], 'utf8')).trim();
const run = token =>
  fetch(origin + '/api/cron/upscale-completion-health', {
    method: 'POST',
    headers: { 'x-cron-secret': token },
    signal: AbortSignal.timeout(20_000),
  });
let denied;
for (let attempt = 0; attempt < 10; attempt++) {
  denied = await run('wrong');
  if (denied.status !== 405) break;
  await delay(1_000);
}
assert.equal(denied?.status, 401);
const result = await run(secret);
assert.equal(result.status, 200);
assert.deepEqual(await result.json(), { success: true, alerted: true });
console.log('Preview accepted the completion-rate alert from synthetic Amplitude totals.');
