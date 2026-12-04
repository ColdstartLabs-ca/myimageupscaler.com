import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const secret = (await readFile(process.argv[2], 'utf8')).trim();
const refresh = token =>
  fetch(origin + '/api/cron/refresh-3kings-sitemap', {
    method: 'POST',
    headers: { 'x-cron-secret': token },
    signal: AbortSignal.timeout(35_000),
  });
let denied;
for (let attempt = 0; attempt < 10; attempt++) {
  denied = await refresh('wrong');
  if (denied.status !== 405) break;
  await delay(1_000);
}
assert.equal(denied?.status, 401);

const batches = await Promise.all(
  Array.from({ length: 4 }, async () => {
    let response = await refresh(secret);
    for (let retry = 0; response.status === 405 && retry < 5; retry++) {
      await response.body?.cancel();
      await delay(1_000);
      response = await refresh(secret);
    }
    const body = await response.json();
    assert.equal(response.status, 200, body.error);
    assert.equal(body.processed, true);
    assert.equal(body.entryCount, 2);
    return body.refreshRunId;
  })
);
assert.equal(new Set(batches).size, 4);

const response = await fetch(origin + '/3-kings-strategy-sitemap.xml', {
  signal: AbortSignal.timeout(15_000),
});
assert.equal(response.status, 200);
assert.match(response.headers.get('content-type') ?? '', /application\/xml/);
assert.match(response.headers.get('cache-control') ?? '', /s-maxage=3600/);
assert.match(response.headers.get('x-robots-tag') ?? '', /noindex/);
const xml = await response.text();
assert.deepEqual(
  [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1]),
  [
    'https://myimageupscaler.com/blog/preview-sitemap-high',
    'https://myimageupscaler.com/blog/preview-sitemap-low',
  ]
);
console.log(JSON.stringify({ batches, orderedSitemapEntries: 2 }));
