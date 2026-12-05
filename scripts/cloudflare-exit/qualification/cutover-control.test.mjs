import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const { outputFiles } = await build({
  stdin: {
    contents: `export { CutoverControl } from '../../../server/cloudflare/cutover-control.mjs';
      export default {
        async fetch(request, env) {
          const { method, args } = await request.json();
          try {
            return Response.json(await env.CUTOVER_CONTROL.getByName('application')[method](...args));
          } catch (error) {
            return Response.json({ error: error.message }, { status: 409 });
          }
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

async function withControl(run, durableObjectsPersist) {
  const mf = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2024-12-30',
    durableObjectsPersist,
    durableObjects: { CUTOVER_CONTROL: { className: 'CutoverControl', useSQLite: true } },
  });
  try {
    await run(async (method, ...args) => {
      const response = await mf.dispatchFetch('http://localhost', {
        method: 'POST',
        body: JSON.stringify({ method, args }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      return result;
    });
  } finally {
    await mf.dispose();
  }
}

test('a fence drains issued writers, rejects stale epochs and permits pre-write reversal', () =>
  withControl(async call => {
    assert.equal((await call('status')).authority, 'supabase');
    const grants = await Promise.allSettled(
      Array.from({ length: 8 }, () => call('acquireWrite', 'legacy', 'supabase', 1))
    );
    assert.equal(grants.filter(grant => grant.status === 'fulfilled').length, 1);
    assert.equal(grants.filter(grant => grant.status === 'rejected').length, 7);

    await call('fence', 1);
    await assert.rejects(call('acquireWrite', 'late', 'supabase', 1), /fenced/);
    await assert.rejects(call('activate', 'cloudflare', 1, 'staging parity'), /unsettled/);
    await call('finishWrite', 'legacy', 'committed', 'legacy transaction id');

    const switched = await call('activate', 'cloudflare', 1, 'staging parity');
    assert.equal(switched.epoch, 2);
    assert.deepEqual(await call('activate', 'cloudflare', 1, 'staging parity'), switched);
    await assert.rejects(call('acquireWrite', 'stale', 'supabase', 1), /stale/);
    const decision = await call('beginRollback', 2);
    assert.equal(decision.action, 'reopen_supabase');
    assert.equal((await call('status')).fenced, true);
    assert.equal((await call('activate', 'supabase', 2, 'rollback check')).epoch, 3);
    assert.deepEqual(await call('beginRollback', 2), decision);
  }));

test('unconfirmed and committed Cloudflare writes each prevent an unsafe authority reversal', () =>
  withControl(async call => {
    await call('fence', 1);
    await call('activate', 'cloudflare', 1, 'staging parity');
    await call('acquireWrite', 'ambiguous', 'cloudflare', 2);
    await call('finishWrite', 'ambiguous', 'uncertain');
    await call('fence', 2);
    assert.equal((await call('status')).rollback, 'recover_forward');
    await assert.rejects(call('activate', 'supabase', 2, 'operator retry'), /unsettled/);

    await call('finishWrite', 'ambiguous', 'aborted', 'verified no database write');
    assert.equal((await call('status')).rollback, 'reopen_supabase');
    await call('activate', 'cloudflare', 2, 'operator recovery');
    await call('acquireWrite', 'authoritative', 'cloudflare', 3);
    await assert.rejects(call('finishWrite', 'authoritative', 'committed'), /proof/);
    await call('finishWrite', 'authoritative', 'committed', 'finance DO ledger 42');
    await call('finishWrite', 'authoritative', 'committed', 'finance DO ledger 42');
    await assert.rejects(
      call('finishWrite', 'authoritative', 'aborted', 'changed decision'),
      /finalized/
    );
    const decision = await call('beginRollback', 3);
    assert.equal(decision.action, 'recover_forward');
    assert.equal(decision.firstCloudflareWrite.proof, 'finance DO ledger 42');
    const state = await call('status');
    assert.equal(state.rollback, 'recover_forward');
    assert.equal(state.firstCloudflareWrite.epoch, 3);
    assert.equal(state.firstCloudflareWrite.proof, 'finance DO ledger 42');
    assert.ok(state.firstCloudflareWrite.recordedAt);
    await assert.rejects(call('activate', 'supabase', 3, 'operator retry'), /first Cloudflare/);
  }));

test('the stored first-write proof blocks a reversal after the control Worker restarts', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'miu-cutover-control-'));
  try {
    await withControl(async call => {
      await call('fence', 1);
      await call('activate', 'cloudflare', 1, 'reconciled');
      await call('acquireWrite', 'persisted', 'cloudflare', 2);
      await call('finishWrite', 'persisted', 'committed', 'ledger 3');
      await call('fence', 2);
    }, stateDir);
    await withControl(async call => {
      const state = await call('status');
      assert.equal(state.firstCloudflareWrite.proof, 'ledger 3');
      assert.equal(state.rollback, 'recover_forward');
      await assert.rejects(call('activate', 'supabase', 2, 'retry'), /first Cloudflare/);
    }, stateDir);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('a rollback decision fences the active epoch and remains stable after an interrupted operator run', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'miu-cutover-rollback-'));
  try {
    let decision;
    await withControl(async call => {
      await call('fence', 1);
      await call('activate', 'cloudflare', 1, 'staging reconciled');
      await call('acquireWrite', 'unknown', 'cloudflare', 2);
      await call('finishWrite', 'unknown', 'uncertain');
      await assert.rejects(call('beginRollback', 1), /epoch is stale/);
      decision = await call('beginRollback', 2);
      assert.equal(decision.action, 'recover_forward');
      assert.equal(decision.authority, 'cloudflare');
      assert.equal(decision.unsettled, 1);
      assert.ok(decision.recordedAt);
      assert.equal((await call('status')).fenced, true);
      await assert.rejects(call('acquireWrite', 'late', 'cloudflare', 2), /fenced/);
    }, stateDir);
    await withControl(async call => {
      await call('finishWrite', 'unknown', 'aborted', 'independent reconciliation');
      assert.deepEqual(await call('beginRollback', 2), decision);
      await assert.rejects(call('activate', 'supabase', 2, 'retry'), /recover forward/);
      await call('activate', 'cloudflare', 2, 'recover forward');
      assert.deepEqual(await call('beginRollback', 2), decision);
      assert.equal((await call('status')).fenced, false);
    }, stateDir);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
