import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { operatorRollbackRequest, runPreviewRollback, runRollback } from '../cutover-rollback.mjs';

const decision = { epoch: 2, action: 'recover_forward', authority: 'cloudflare', unsettled: 1 };

test('rerunning the base rollback after --resume-cloudflare reports the reopened state', async () => {
  const reopened = { authority: 'cloudflare', epoch: 3, fenced: false };
  const calls = [];
  const request = async step => {
    calls.push(step);
    return { decision, state: reopened };
  };
  assert.deepEqual(await runPreviewRollback(request), { decision, state: reopened });
  assert.deepEqual(calls, ['begin']);
});

test('an unreconciled unfenced recover-forward decision still fails closed', async () => {
  const request = async () => ({
    decision,
    state: { authority: 'cloudflare', epoch: 2, fenced: false },
  });
  await assert.rejects(runPreviewRollback(request), /did not verify|pending reconciliation/);
});

const { outputFiles } = await build({
  stdin: {
    contents: `export { CutoverControl } from '../../../server/cloudflare/cutover-control.mjs';
      import { handleCutoverOperator } from '../../../server/cloudflare/cutover-operator.mjs';
      export default {
        async fetch(request, env) {
          const url = new URL(request.url);
          if (url.pathname === '/__operator/cutover') return handleCutoverOperator(request, env);
          const { method, args } = await request.json();
          return Response.json(await env.CUTOVER_CONTROL.getByName('application')[method](...args));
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

const token = 'operator-secret-for-tests';

async function operator({ configured = true, run }) {
  const mf = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2024-12-30',
    bindings: configured ? { CUTOVER_OPERATOR_TOKEN: token } : {},
    durableObjects: { CUTOVER_CONTROL: { className: 'CutoverControl', useSQLite: true } },
  });
  try {
    const call = async (method, ...args) =>
      (
        await mf.dispatchFetch('http://localhost/control', {
          method: 'POST',
          body: JSON.stringify({ method, args }),
        })
      ).json();
    const request = (step, details) =>
      operatorRollbackRequest('http://localhost', token, step, details, (url, init) =>
        mf.dispatchFetch(url, init)
      );
    // Walk the control to epoch 4 on Cloudflare so no step can rely on epochs 2 and 3.
    await call('fence', 1);
    await call('activate', 'cloudflare', 1, 'one');
    await call('fence', 2);
    await call('activate', 'supabase', 2, 'two');
    await call('fence', 3);
    await call('activate', 'cloudflare', 3, 'three');
    await run({ mf, call, request });
  } finally {
    await mf.dispose();
  }
}

test('the operator endpoint is hidden without a secret and rejects wrong or missing tokens', async () => {
  const post = (mf, headers) =>
    mf.dispatchFetch('http://localhost/__operator/cutover', {
      method: 'POST',
      headers,
      body: JSON.stringify({ step: 'status' }),
    });
  await operator({
    configured: false,
    run: async ({ mf }) => {
      assert.equal((await post(mf, { authorization: 'Bearer anything' })).status, 404);
      assert.equal((await post(mf, {})).status, 404);
    },
  });
  await operator({
    run: async ({ mf, request }) => {
      assert.equal((await post(mf, {})).status, 401);
      assert.equal((await post(mf, { authorization: 'Bearer wrong' })).status, 401);
      assert.equal((await post(mf, { authorization: 'Bearer ' + token + 'x' })).status, 401);
      assert.equal((await mf.dispatchFetch('http://localhost/__operator/cutover')).status, 404);
      assert.equal((await post(mf, { authorization: 'Bearer ' + token })).status, 200);
      assert.equal((await request('status')).epoch, 4);
    },
  });
});

test('a pre-write rollback at epoch 4 reopens Supabase at epoch 5 and a rerun repeats it', async () => {
  await operator({
    run: async ({ request }) => {
      const result = await runRollback(request, { replay: () => undefined });
      assert.equal(result.decision.epoch, 4);
      assert.equal(result.decision.action, 'reopen_supabase');
      assert.deepEqual(
        [result.state.authority, result.state.epoch, result.state.fenced],
        ['supabase', 5, false]
      );
      assert.deepEqual(await runRollback(request, { replay: () => undefined, epoch: 4 }), result);
    },
  });
});

test('an ambiguous write stays fenced, resumes forward at epoch 5 and every rerun repeats it', async () => {
  await operator({
    run: async ({ call, request }) => {
      await call('acquireWrite', 'ambiguous-write', 'cloudflare', 4);
      await call('finishWrite', 'ambiguous-write', 'uncertain');
      const fenced = await runRollback(request);
      assert.equal(fenced.decision.action, 'recover_forward');
      assert.equal(fenced.state.fenced, true);
      assert.deepEqual(await runRollback(request, { epoch: 4 }), fenced);
      await assert.rejects(request('reopen', { epoch: 4 }), /failed \(409\)/);
      await assert.rejects(runRollback(request, { resumeProof: ' ' }), /proof is required/);

      const resumed = await runRollback(request, { resumeProof: 'verified in the legacy log' });
      assert.deepEqual(
        [resumed.state.authority, resumed.state.epoch, resumed.state.fenced],
        ['cloudflare', 5, false]
      );
      assert.deepEqual(await runRollback(request, { epoch: 4 }), {
        decision: resumed.decision,
        state: resumed.state,
      });
      assert.deepEqual(
        await runRollback(request, { epoch: 4, resumeProof: 'verified in the legacy log' }),
        resumed
      );
      assert.equal((await call('status')).unsettled, 0);
    },
  });
});

test('a plain begin after a finished rollback and a later promotion fences the current epoch', async () => {
  await operator({
    run: async ({ call, request }) => {
      const first = await runRollback(request, { replay: () => undefined });
      assert.equal(first.state.epoch, 5);
      // A plain begin right after the cycle fences the current epoch; it never returns the
      // recorded epoch-4 decision while writes stay open.
      const incident = await request('begin');
      assert.equal(incident.decision.epoch, 5);
      assert.equal(incident.state.fenced, true);
      // Promote again: Cloudflare is the unfenced authority at epoch 6.
      await call('activate', 'cloudflare', 5, 'second promotion');
      const second = await runRollback(request, { replay: () => undefined });
      assert.equal(second.decision.epoch, 6);
      assert.deepEqual(
        [second.state.authority, second.state.epoch, second.state.fenced],
        ['supabase', 7, false]
      );
      // The first rollback stays recorded and repeatable by its epoch.
      assert.deepEqual((await request('begin', { epoch: 4 })).decision, first.decision);
    },
  });
});

// Walk an already fenced-and-reopened control onto Supabase at epoch 5 (the harness starts on Cloudflare).
async function toSupabase(call) {
  await call('fence', 4);
  await call('activate', 'supabase', 4, 'back to legacy');
}

test('a stuck legacy lease is listed and settled while fenced, then the frozen verify decision reopens Supabase', async () => {
  await operator({
    run: async ({ call, request }) => {
      await toSupabase(call);
      await call('acquireWrite', 'stuck-write', 'supabase', 5);
      const blocked = await request('begin');
      assert.equal(blocked.decision.action, 'verify_legacy_writes');
      assert.equal(blocked.decision.unsettled, 1);
      await assert.rejects(request('reopen', { epoch: 5 }), /failed \(409\)/);
      assert.deepEqual((await request('unsettled')).leases, [
        { operationId: 'stuck-write', authority: 'supabase', epoch: 5, outcome: 'active' },
      ]);
      await assert.rejects(
        request('settle', { operationId: 'stuck-write', outcome: 'aborted', proof: ' ' }),
        /proof is required/
      );
      await assert.rejects(
        request('settle', { operationId: 'stuck-write', outcome: 'uncertain', proof: 'x' }),
        /committed or aborted/
      );
      const settled = await request('settle', {
        operationId: 'stuck-write',
        outcome: 'aborted',
        proof: 'no row in the legacy log',
      });
      assert.equal(settled.unsettled, 0);
      // The recorded decision re-reads the live state instead of refusing forever.
      const result = await runRollback(request, { replay: () => undefined, epoch: 5 });
      assert.equal(result.decision.action, 'reopen_supabase');
      assert.deepEqual(
        [result.state.authority, result.state.epoch, result.state.fenced],
        ['supabase', 6, false]
      );
    },
  });
});

test('settle refuses an unfenced control, a Cloudflare lease and an unknown lease', async () => {
  await operator({
    run: async ({ call, request }) => {
      await call('acquireWrite', 'cf-write', 'cloudflare', 4);
      const settle = operationId =>
        request('settle', { operationId, outcome: 'committed', proof: 'checked' });
      await assert.rejects(settle('cf-write'), /only while fenced/);
      await request('begin');
      await assert.rejects(settle('cf-write'), /legacy Supabase write/);
      await assert.rejects(settle('missing'), /Unknown write operation/);
    },
  });
});

test('listing and recovering forward walk past 100 unsettled leases', async () => {
  await operator({
    run: async ({ call, request }) => {
      for (let index = 0; index < 101; index++)
        await call('acquireWrite', 'lease-' + String(index).padStart(3, '0'), 'cloudflare', 4);
      await request('begin');
      const first = await request('unsettled');
      assert.equal(first.unsettled, 101);
      assert.equal(first.leases.length, 100);
      const second = await request('unsettled', { after: first.leases.at(-1).operationId });
      assert.deepEqual(
        second.leases.map(lease => lease.operationId),
        ['lease-100']
      );
      const resumed = await request('recover-forward', { epoch: 4, proof: 'verified' });
      assert.deepEqual(
        [resumed.authority, resumed.epoch, resumed.fenced, resumed.unsettled],
        ['cloudflare', 5, false, 0]
      );
    },
  });
});
