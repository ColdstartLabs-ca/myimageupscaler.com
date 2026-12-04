import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const { outputFiles } = await build({
  stdin: {
    contents: `export { CutoverControl } from '../../../server/cloudflare/cutover-control.mjs';
      import { gateApplicationWrite } from '../../../server/cloudflare/cutover-request-gate.mjs';
      export default {
        async fetch(request, env, ctx) {
          const url = new URL(request.url);
          if (url.pathname === '/control') {
            const { method, args } = await request.json();
            try {
              return Response.json(await env.CUTOVER_CONTROL.getByName('application')[method](...args));
            } catch (error) {
              return Response.json({ error: error.message }, { status: 409 });
            }
          }
          const appEnv = {
            ...env,
            CUTOVER_WRITE_LEASES: request.headers.get('x-leases') ?? '1',
            WRITE_AUTHORITY: request.headers.get('x-authority') ?? 'supabase',
            CUTOVER_CALLBACK_WAIT_MS: request.headers.get('x-callback-wait') ?? undefined,
          };
          return gateApplicationWrite(request, appEnv, ctx, (_request, _env, leasedCtx) => {
            leasedCtx.waitUntil(new Promise(resolve => setTimeout(resolve, 300)));
            return new Response('handled', { status: Number(request.headers.get('x-status') ?? 200) });
          });
        },
      };`,
    resolveDir: import.meta.dirname,
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'esm',
  external: ['cloudflare:*'],
});

test('every application writer is fenced, bound to its authority and drained before promotion', async () => {
  const mf = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2024-12-30',
    durableObjects: { CUTOVER_CONTROL: { className: 'CutoverControl', useSQLite: true } },
  });
  try {
    const call = async (method, ...args) => {
      const response = await mf.dispatchFetch('http://localhost/control', {
        method: 'POST',
        body: JSON.stringify({ method, args }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      return result;
    };
    const send = (method, path, headers = {}) =>
      mf.dispatchFetch('http://localhost' + path, { method, headers });

    // A writer lease outlives the response until its waitUntil work settles.
    assert.equal((await send('POST', '/api/checkout')).status, 200);
    assert.equal((await call('status')).unsettled, 1);
    // An operator can find the lease and its edge ray if the request dies before settling.
    const [lease] = await call('unsettledWrites');
    assert.match(lease.operationId, /^request:local:[0-9a-f-]{36}$/);
    assert.equal(lease.outcome, 'active');
    await call('fence', 1);
    await assert.rejects(call('activate', 'cloudflare', 1, 'proof'), /unsettled/);
    await sleep(600);
    assert.equal((await call('status')).unsettled, 0);

    // While fenced: writers (including GET writers) retry, reads and self-fenced routes pass.
    const fenced = await send('PATCH', '/api/email/preferences');
    assert.equal(fenced.status, 503);
    assert.equal(fenced.headers.get('retry-after'), '3');
    assert.equal((await send('GET', '/api/upscale')).status, 503);
    assert.equal((await send('GET', '/api/credits/history')).status, 200);
    assert.equal((await send('POST', '/api/webhooks/stripe')).status, 200);
    // Native auth writes D1 and the credit account, so it is fenced like every other writer.
    assert.equal((await send('POST', '/api/auth/sign-in/email')).status, 503);
    assert.equal((await send('GET', '/api/auth/callback/google')).status, 503);
    assert.equal((await send('GET', '/api/auth/get-session')).status, 200);
    assert.equal((await send('POST', '/api/checkout', { 'x-leases': '0' })).status, 200);
    assert.equal((await call('status')).unsettled, 0);

    // After promotion a Supabase-bound version cannot write; the Cloudflare version can.
    await call('activate', 'cloudflare', 1, 'proof');
    assert.equal((await send('POST', '/api/checkout')).status, 503);
    // A rejected request settles without becoming the first Cloudflare write.
    const cloudflare = { 'x-authority': 'cloudflare' };
    assert.equal(
      (await send('POST', '/api/gallery', { ...cloudflare, 'x-status': '401' })).status,
      401
    );
    await sleep(600);
    assert.equal((await call('status')).unsettled, 0);
    assert.equal((await call('status')).firstCloudflareWrite, undefined);
    // Auth origin refusals and unknown auth routes write nothing.
    for (const status of ['403', '404']) {
      assert.equal(
        (await send('POST', '/api/auth/sign-in/email', { ...cloudflare, 'x-status': status }))
          .status,
        Number(status)
      );
    }
    await sleep(600);
    assert.equal((await call('status')).firstCloudflareWrite, undefined);
    // A 403 from /api/upscale follows a processing_jobs write, so it counts too.
    assert.equal(
      (await send('POST', '/api/upscale', { ...cloudflare, 'x-status': '403' })).status,
      403
    );
    await sleep(600);
    const state = await call('status');
    assert.equal(state.unsettled, 0);
    assert.equal(state.firstCloudflareWrite.proof, 'POST /api/upscale 403');
    assert.equal(state.rollback, 'recover_forward');
  } finally {
    await mf.dispose();
  }
});

test('an OAuth callback waits out a fence for a bounded time, other writers do not', async () => {
  const mf = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2024-12-30',
    durableObjects: { CUTOVER_CONTROL: { className: 'CutoverControl', useSQLite: true } },
  });
  try {
    const call = async (method, ...args) => {
      const response = await mf.dispatchFetch('http://localhost/control', {
        method: 'POST',
        body: JSON.stringify({ method, args }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      return result;
    };
    const send = (method, path, headers = {}) =>
      mf.dispatchFetch('http://localhost' + path, { method, headers });
    const callback = { 'x-authority': 'cloudflare', 'x-callback-wait': '3000' };
    const callbackPath = '/api/auth/callback/google';

    // The fence lifts while the callback waits: it proceeds and records the first write.
    await call('fence', 1);
    const waiting = send('GET', callbackPath, callback);
    await sleep(400);
    await call('activate', 'cloudflare', 1, 'proof');
    assert.equal((await waiting).status, 200);
    await sleep(600);
    assert.equal((await call('status')).firstCloudflareWrite.proof, 'GET ' + callbackPath + ' 200');

    // The fence never lifts: the callback gives up after the bound with the usual 503.
    await call('fence', 2);
    let started = Date.now();
    const expired = await send('GET', callbackPath, { ...callback, 'x-callback-wait': '700' });
    assert.equal(expired.status, 503);
    assert.equal(expired.headers.get('retry-after'), '3');
    assert.ok(Date.now() - started >= 650);

    // Every other writer keeps the immediate 503, even with a long callback bound configured.
    started = Date.now();
    assert.equal((await send('POST', '/api/checkout', callback)).status, 503);
    assert.equal((await send('POST', '/api/auth/sign-in/email', callback)).status, 503);
    assert.ok(Date.now() - started < 2000);
  } finally {
    await mf.dispose();
  }
});
