import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const scenarios = ['pre-write', 'confirmed', 'ambiguous'];

export async function previewRollbackRequest(token, id, scenario, step, details) {
  const response = await fetch(origin + '/__preview/rollback-drill', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ ...details, id, scenario, step }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(`Rollback ${step} failed (${response.status}): ${data?.error ?? 'no details'}`);
  return data;
}

export async function runPreviewRollback(
  request,
  { replay = () => request('replay'), interruptAfterFence = false, resumeProof } = {}
) {
  const { decision, state } = await request('begin');
  const reopenedAuthority = decision.action === 'recover_forward' ? 'cloudflare' : 'supabase';
  if (
    decision.epoch !== 2 ||
    (!state.fenced && (state.epoch !== 3 || state.authority !== reopenedAuthority))
  )
    throw new Error('Rollback did not verify a fenced epoch or an already-completed reversal');

  if (interruptAfterFence) {
    if (!state.fenced) throw new Error('Interruption requires a fenced state');
    process.kill(process.pid, 'SIGTERM');
  } else if (
    decision.action === 'reopen_supabase' &&
    decision.unsettled === 0 &&
    !decision.firstCloudflareWrite
  ) {
    const reopened = await request('reopen');
    if (reopened.authority !== 'supabase' || reopened.fenced || reopened.epoch !== 3)
      throw new Error('Rollback did not verify the reopened legacy authority');
    return { decision, state: reopened, replay: await replay() };
  } else if (decision.action === 'recover_forward' && resumeProof) {
    const resumed = await request('recover-forward', { proof: resumeProof });
    if (resumed.authority !== 'cloudflare' || resumed.fenced || resumed.epoch !== 3)
      throw new Error('Rollback did not verify the resumed Cloudflare authority');
    return { decision, state: resumed };
  } else if (decision.action === 'recover_forward' && state.fenced) {
    return { decision, state };
  } else if (
    decision.action === 'recover_forward' &&
    state.authority === 'cloudflare' &&
    state.epoch === decision.epoch + 1
  ) {
    // A rerun after --resume-cloudflare finds Cloudflare already reopened: report it.
    return { decision, state };
  } else {
    throw new Error('Rollback is fenced pending reconciliation');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [target, id, scenario, tokenFile, fault, resumeProof] = process.argv.slice(2);
  if (
    target !== '--preview' ||
    !/^[a-f0-9-]{36}$/.test(id ?? '') ||
    !scenarios.includes(scenario) ||
    !tokenFile ||
    (fault && !['--interrupt-after-fence', '--resume-cloudflare'].includes(fault)) ||
    (fault === '--resume-cloudflare' && !resumeProof?.trim())
  ) {
    throw new Error(
      'Usage: node cutover-rollback.mjs --preview ID SCENARIO OPERATOR_TOKEN_FILE ' +
        '[--interrupt-after-fence | --resume-cloudflare VERIFIED_PROOF]'
    );
  }
  const token = (await readFile(tokenFile, 'utf8')).trim();
  const request = (step, details) => previewRollbackRequest(token, id, scenario, step, details);
  const output = await runPreviewRollback(request, {
    interruptAfterFence: fault === '--interrupt-after-fence',
    resumeProof: fault === '--resume-cloudflare' ? resumeProof : undefined,
  });
  console.log(JSON.stringify(output));
}
