import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const request = (path, options) =>
  fetch(origin + path, { ...options, signal: AbortSignal.timeout(25_000) });

async function signIn(email) {
  const response = await request('/__preview/supabase/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'PreviewOnly2026!' }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

const [owner, other] = await Promise.all([
  signIn('preview@example.test'),
  signIn('preview-alt@example.test'),
]);
const bridge = await request('/api/auth/bridge', {
  method: 'POST',
  headers: { origin, authorization: 'Bearer ' + owner.access_token },
});
assert.equal(bridge.status, 204);
const cookie = bridge.headers
  .getSetCookie()
  .map(value => value.split(';')[0])
  .join('; ');
assert.ok(cookie);
const expected = await readFile(
  new URL('../../../public/before-after/women-after.webp', import.meta.url)
);

const list = async () => {
  const response = await request('/api/gallery?page_size=1', { headers: { cookie } });
  assert.equal(response.status, 200);
  return response.json();
};
const before = (await list()).usage;
const available = before.max_allowed - before.current_count;
assert.ok(available > 0 && available < 8);
const runId = 'preview-write-' + randomUUID();
const save = (index, requestOrigin = origin, headers = {}) => {
  const form = new FormData();
  form.set('file', new File([expected], runId + '-' + index + '.webp', { type: 'image/webp' }));
  form.set('width', '1200');
  form.set('height', '810');
  form.set('processingMode', 'upscale');
  return request('/api/gallery', {
    method: 'POST',
    headers: { origin: requestOrigin, cookie, 'X-User-Id': other.user.id, ...headers },
    body: form,
  });
};
const operatorFile = process.argv[2];
if (operatorFile) {
  const authorization = 'Bearer ' + (await readFile(operatorFile, 'utf8')).trim();
  const id = randomUUID();
  const scope = { authorization, 'x-miu-preview-stripe-writer': id };
  const control = async action => {
    const response = await request('/__preview/stripe-writer', {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ id, action }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const remove = (imageId, headers = {}) =>
    request('/api/gallery/' + imageId, {
      method: 'DELETE',
      headers: { origin, cookie, ...scope, ...headers },
    });

  assert.equal((await save(-1, origin, { ...scope, authorization: 'Bearer wrong' })).status, 401);
  const initial = await control('activate');
  assert.equal(initial.epoch, 2);
  assert.equal((await save(-1, origin, { ...scope, cookie: '' })).status, 401);
  assert.equal((await control('state')).unsettled, 0);
  assert.equal((await control('state')).firstCloudflareWrite, undefined);

  const response = await save(0, origin, scope);
  assert.equal(response.status, 201, await response.clone().text());
  const { data: image } = await response.json();
  let fenced = false;
  try {
    assert.equal(image.user_id, owner.user.id);
    assert.equal(
      (await control('state')).firstCloudflareWrite.proof,
      'Gallery image saved ' + image.id
    );

    const fenceStarted = performance.now();
    await control('fence');
    fenced = true;
    const [blockedSave, blockedDelete, gallery, asset] = await Promise.all([
      save(1, origin, scope),
      remove(image.id),
      list(),
      request(image.signed_url, { headers: { cookie } }),
    ]);
    for (const blocked of [blockedSave, blockedDelete]) {
      assert.equal(blocked.status, 503, await blocked.clone().text());
      assert.equal(blocked.headers.get('retry-after'), '3');
    }
    assert.equal(gallery.usage.current_count, before.current_count + 1);
    assert.equal(asset.status, 200);
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()), expected);
    assert.equal((await control('rollback')).action, 'recover_forward');
    assert.equal((await control('resume')).epoch, 3);
    fenced = false;
    const fenceMs = Math.round(performance.now() - fenceStarted);
    assert.ok(fenceMs < 10_000, 'Gallery fence exceeded 10 seconds: ' + fenceMs);

    const removed = await remove(image.id);
    assert.equal(removed.status, 200, await removed.clone().text());
    const state = await control('state');
    assert.equal(state.unsettled, 0);
    assert.equal(state.firstCloudflareWrite.proof, 'Gallery image saved ' + image.id);
    assert.equal((await list()).usage.current_count, before.current_count);
    assert.equal((await request(image.signed_url, { headers: { cookie } })).status, 404);
    console.log(
      JSON.stringify({
        id,
        imageId: image.id,
        storagePath: image.storage_path,
        fenceMs,
        bytes: expected.byteLength,
      })
    );
  } finally {
    if (fenced) await control('resume');
    if ((await list()).usage.current_count > before.current_count) await remove(image.id);
  }
}

assert.equal((await save(-1, 'https://another.example.test')).status, 403);
const attempts = await Promise.allSettled(
  Array.from({ length: available + 1 }, async (_, index) => {
    const response = await save(index);
    return { status: response.status, body: await response.json() };
  })
);
const created = attempts.flatMap(result =>
  result.status === 'fulfilled' && result.value.status === 201 ? [result.value.body.data] : []
);
try {
  for (const result of attempts) {
    if (result.status === 'rejected') throw result.reason;
    const { status, body } = result.value;
    if (status !== 201) {
      assert.equal(status, 403, JSON.stringify(body.error));
      assert.match(body.error.message, /Gallery limit exceeded/);
    }
  }
  assert.equal(created.length, available);
  assert.equal((await list()).usage.current_count, before.max_allowed);
  for (const image of created) {
    assert.equal(image.user_id, owner.user.id);
    assert.match(image.storage_path, new RegExp('^' + owner.user.id + '/'));
    const asset = await request(image.signed_url, { headers: { cookie } });
    assert.equal(asset.status, 200);
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()), expected);
  }
  const foreign = await request('/api/gallery/' + created[0].id, {
    method: 'DELETE',
    headers: { authorization: 'Bearer ' + other.access_token },
  });
  assert.equal(foreign.status, 404);
  const crossOrigin = await request('/api/gallery/' + created[0].id, {
    method: 'DELETE',
    headers: { origin: 'https://another.example.test', cookie },
  });
  assert.equal(crossOrigin.status, 403);
} finally {
  for (const image of created) {
    const removed = await request('/api/gallery/' + image.id, {
      method: 'DELETE',
      headers: { origin, cookie },
    });
    assert.equal(removed.status, 200, await removed.clone().text());
    assert.equal((await request(image.signed_url, { headers: { cookie } })).status, 404);
  }
}

assert.equal((await list()).usage.current_count, before.current_count);
console.log(
  JSON.stringify({
    owner: owner.user.id,
    accepted: created.length,
    rejected: attempts.length - created.length,
    deleted: created.map(({ id, storage_path }) => ({ id, storage_path })),
    bytes: expected.byteLength,
  })
);
