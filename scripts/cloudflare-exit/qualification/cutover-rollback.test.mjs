import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runPreviewRollback } from '../cutover-rollback.mjs';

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
