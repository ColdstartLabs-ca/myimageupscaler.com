import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const key = (await readFile(process.argv[2], 'utf8')).trim();
const bytes = await readFile(
  new URL('../../../public/before-after/women-after.webp', import.meta.url)
);
const tag = 'preview-' + randomUUID().slice(0, 8);
const send = (path, options) =>
  fetch(origin + path, { ...options, signal: AbortSignal.timeout(20_000) });
assert.equal((await send('/api/blog/images')).status, 401);
assert.equal((await send('/api/blog/images/upload', { method: 'POST' })).status, 401);

async function upload(alt, tags) {
  const form = new FormData();
  form.set(
    'file',
    new File([bytes], 'preview-blog-' + randomUUID() + '.webp', { type: 'image/webp' })
  );
  form.set('alt_text', alt);
  form.set('tags', tags.join(','));
  form.set('image_type', 'inline');
  const response = await send('/api/blog/images/upload', {
    method: 'POST',
    headers: { 'x-api-key': key },
    body: form,
  });
  assert.equal(response.status, 201, await response.clone().text());
  const { data } = await response.json();
  assert.match(data.metadata_id, /^[a-f0-9-]{36}$/);
  assert.match(data.key, /^\d{4}\/\d{2}\/\d+-preview-blog-[a-f0-9-]{36}\.webp$/);
  return data;
}
const first = await upload('Preview caption one', [tag]);
console.log(JSON.stringify({ saved: first.metadata_id, storagePath: first.key }));
const second = await upload('Preview caption two', [tag, 'comparison']);
console.log(JSON.stringify({ saved: second.metadata_id, storagePath: second.key }));

async function search(tags, imageType, offset = 0) {
  const params = new URLSearchParams({
    tags,
    image_type: imageType,
    limit: '1',
    offset: String(offset),
  });
  const response = await send('/api/blog/images?' + params, { headers: { 'x-api-key': key } });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
const newest = await search(tag, 'inline');
assert.deepEqual(newest.pagination, { total: 2, limit: 1, offset: 0, hasMore: true });
assert.equal(newest.data[0].url, second.url);
const previous = await search(tag, 'inline', 1);
assert.equal(previous.data[0].url, first.url);
assert.equal(previous.pagination.hasMore, false);
const matched = await search(tag + ',comparison', 'inline');
assert.equal(matched.pagination.total, 1);
assert.equal(matched.data[0].alt_text, 'Preview caption two');
assert.deepEqual(matched.data[0].tags, [tag, 'comparison']);
assert.equal(matched.data[0].width, 1200);
assert.equal(matched.data[0].height, 810);
assert.deepEqual((await search(tag, 'featured')).data, []);
console.log(
  JSON.stringify({
    total: newest.pagination.total,
    exactTagMatch: matched.pagination.total,
    bytes: bytes.byteLength,
  })
);
