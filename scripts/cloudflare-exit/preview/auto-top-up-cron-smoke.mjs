import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const owner = '2e154c28-1d6e-49a9-9d35-034989af8545';
const [mode, operatorPath, secretPath] = process.argv.slice(2);
const secret = (await readFile(secretPath, 'utf8')).trim();
const run = headers =>
  fetch(origin + '/api/cron/auto-top-up', {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(30_000),
  });
const headers = { 'x-cron-secret': secret };

if (mode === 'replay') {
  const response = await run(headers);
  assert.equal(response.status, 200, await response.clone().text());
  console.log(JSON.stringify(await response.json()));
} else {
  assert.equal(mode, 'charge');
  const operator = (await readFile(operatorPath, 'utf8')).trim();
  const seed = await fetch(origin + '/__preview/credit-authority', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + operator, 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'importBalances', args: [owner, 0, 1] }),
  });
  assert.equal(seed.status, 200, await seed.clone().text());
  assert.equal((await run()).status, 401);
  assert.equal((await run({ 'x-cron-secret': 'invalid' })).status, 401);
  const responses = await Promise.all(Array.from({ length: 5 }, () => run(headers)));
  for (const response of responses)
    assert.equal(response.status, 200, await response.clone().text());
  const runs = await Promise.all(responses.map(async response => (await response.json()).data));
  assert.equal(
    runs.reduce((total, value) => total + value.claimed, 0),
    1
  );
  assert.equal(
    runs.reduce((total, value) => total + value.paymentPending, 0),
    1
  );
  assert.equal(
    runs.reduce((total, value) => total + value.failed, 0),
    0
  );
  console.log(JSON.stringify(runs));
}
