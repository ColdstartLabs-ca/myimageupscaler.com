import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { previewRollbackRequest } from '../cutover-rollback.mjs';

const [tokenFile] = process.argv.slice(2);
const token = (await readFile(tokenFile, 'utf8')).trim();
const cli = fileURLToPath(new URL('../cutover-rollback.mjs', import.meta.url));
const run = (id, scenario, ...args) =>
  promisify(execFile)(process.execPath, [cli, '--preview', id, scenario, tokenFile, ...args], {
    timeout: 60000,
  });

const results = [];
for (const [scenario, interrupt] of [
  ['pre-write', false],
  ['confirmed', false],
  ['ambiguous', false],
  ['pre-write', true],
]) {
  const id = randomUUID();
  const started = performance.now();
  const prepare = await previewRollbackRequest(token, id, scenario, 'prepare');
  assert.equal(prepare.authority, 'cloudflare');
  await assert.rejects(
    previewRollbackRequest(token, id, scenario, 'replay'),
    /not the active authority/
  );
  let interruptedDecision;
  if (interrupt) {
    await assert.rejects(run(id, scenario, '--interrupt-after-fence'), { signal: 'SIGTERM' });
    const checkpoint = await previewRollbackRequest(token, id, scenario, 'begin');
    assert.equal(checkpoint.state.fenced, true);
    interruptedDecision = checkpoint.decision;
  }

  const output = JSON.parse((await run(id, scenario)).stdout);
  const repeat = JSON.parse((await run(id, scenario)).stdout);
  assert.deepEqual(repeat, output);
  if (scenario === 'pre-write') {
    assert.equal(output.decision.action, 'reopen_supabase');
    assert.equal(output.state.epoch, 3);
    assert.equal(output.state.authority, 'supabase');
    assert.equal(output.state.fenced, false);
    assert.equal(output.replay.eventId, 'evt_preview_rollback_' + id);
    assert.equal(output.replay.receivedEpoch, 2);
    if (interruptedDecision) assert.deepEqual(output.decision, interruptedDecision);
  } else {
    assert.equal(output.decision.action, 'recover_forward');
    assert.equal(output.decision.unsettled, scenario === 'ambiguous' ? 1 : 0);
    assert.equal(Boolean(output.decision.firstCloudflareWrite), scenario === 'confirmed');
    assert.equal(output.state.fenced, true);
    assert.ok(!output.replay);
    await assert.rejects(previewRollbackRequest(token, id, scenario, 'reopen'), /failed \(409\)/);
    await assert.rejects(
      previewRollbackRequest(token, id, scenario, 'replay'),
      /not the active authority/
    );
    // After the operator verifies the uncertain write, the same command reopens Cloudflare.
    const proof = 'D1 receipt verified for ' + id;
    const resumed = JSON.parse((await run(id, scenario, '--resume-cloudflare', proof)).stdout);
    const resumedAgain = JSON.parse((await run(id, scenario, '--resume-cloudflare', proof)).stdout);
    assert.deepEqual(resumedAgain, resumed);
    assert.deepEqual(resumed.decision, output.decision);
    assert.equal(resumed.state.authority, 'cloudflare');
    assert.equal(resumed.state.epoch, 3);
    assert.equal(resumed.state.fenced, false);
    assert.equal(resumed.state.unsettled, 0);
    assert.equal(
      resumed.state.firstCloudflareWrite.proof,
      scenario === 'ambiguous' ? proof : 'Synthetic preview write proof'
    );
    await assert.rejects(previewRollbackRequest(token, id, scenario, 'reopen'), /failed \(409\)/);
  }
  results.push({
    id,
    scenario,
    interrupted: interrupt,
    elapsedMs: Math.round(performance.now() - started),
  });
}
console.log(JSON.stringify(results));
