import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const key = (await readFile(process.argv[2], 'utf8')).trim();
const suffix = randomUUID();
const slug = 'preview-worker-blog-' + suffix;
const tag = 'preview-' + suffix.slice(0, 8);
const title = 'Preview blog storage fixture';
const marker = 'Verified article ' + suffix;
const base = '/api/blog/posts';
const path = base + '/' + slug;
const publicPath = '/blog/' + slug;
const draft = {
  slug,
  title,
  description: 'Synthetic article for preview storage and public rendering verification.',
  author: 'Preview Verification',
  content:
    'A synthetic article verifies that the Worker reads and renders blog content from its own database. '.repeat(
      3
    ),
  category: 'Preview',
  tags: [tag],
};
const request = (url, method = 'GET', body, apiKey = key) =>
  fetch(origin + url, {
    method,
    headers: { 'x-api-key': apiKey, ...(body && { 'content-type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
const publicGet = url => fetch(origin + url, { signal: AbortSignal.timeout(30_000) });

let denied;
for (let attempt = 0; attempt < 10; attempt++) {
  denied = await request(base, 'POST', draft, 'wrong');
  if (denied.status !== 405) break;
  await delay(1_000);
}
assert.equal(denied?.status, 401);
const created = await request(base, 'POST', draft);
assert.equal(created.status, 201);
const original = (await created.json()).data;
assert.equal(original.status, 'draft');
assert.equal((await publicGet(publicPath)).status, 404);

const edited = await request(path, 'PATCH', { content: marker + '\n\n' + draft.content });
assert.equal(edited.status, 200);
assert.equal((await edited.json()).data.id, original.id);
const listing = await request(base + '?status=draft&tag=' + encodeURIComponent(tag));
assert.equal(listing.status, 200);
const inventory = await listing.json();
assert.deepEqual(
  inventory.data.map(post => post.slug),
  [slug]
);

const [first, duplicate] = await Promise.all(
  Array.from({ length: 2 }, async () => {
    const result = await request(path + '/publish', 'POST');
    assert.equal(result.status, 200);
    return (await result.json()).data;
  })
);
assert.equal(first.status, 'published');
assert.equal(first.published_at, duplicate.published_at);
assert.equal(first.id, original.id);
const page = await publicGet(publicPath);
assert.equal(page.status, 200);
assert.match(page.headers.get('x-robots-tag') ?? '', /noindex/);
const html = await page.text();
assert.ok(html.includes(marker));
assert.ok(html.includes(title));
const expectedLocation = '<loc>https://myimageupscaler.com' + publicPath + '</loc>';
let included = false;
for (let attempt = 0; attempt < 10; attempt++) {
  const sitemap = await publicGet('/sitemap-blog.xml');
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers.get('cache-control') ?? '', /s-maxage=3600/);
  included = (await sitemap.text()).includes(expectedLocation);
  if (included) break;
  await delay(1_000);
}
assert.ok(included, 'New publication must appear in the preview blog sitemap');

const reverted = await request(path + '/unpublish', 'POST');
assert.equal(reverted.status, 200);
const hidden = (await reverted.json()).data;
assert.equal(hidden.status, 'draft');
assert.equal(hidden.published_at, first.published_at);
assert.equal((await publicGet(publicPath)).status, 404);
assert.equal((await request(path, 'DELETE')).status, 200);
assert.equal((await request(path)).status, 404);
console.log(
  JSON.stringify({
    slug,
    postId: original.id,
    publicRender: true,
    sitemap: true,
    unpublished: true,
  })
);
