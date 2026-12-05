import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const previewOrigin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const scenarios = ['pre-write', 'confirmed', 'ambiguous'];

export async function previewRollbackRequest(token, id, scenario, step, details) {
  const response = await fetch(previewOrigin + '/__preview/rollback-drill', {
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

// Production operator endpoint of the application Worker (server/cloudflare/cutover-operator.mjs).
export async function operatorRollbackRequest(
  origin,
  token,
  step,
  details,
  fetchImpl = globalThis.fetch
) {
  const response = await fetchImpl(origin + '/__operator/cutover', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ ...details, step }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(`Rollback ${step} failed (${response.status}): ${data?.error ?? 'no details'}`);
  return data;
}

// Every epoch comes from the recorded decision (decision.epoch fenced, decision.epoch + 1 after
// reopening), so the same command serves any cutover epoch. `epoch` names the epoch to fence (a rerun passes the one the first run fenced).
export async function runRollback(
  request,
  { replay = () => request('replay'), interruptAfterFence = false, resumeProof, epoch } = {}
) {
  const { decision, state } = await request('begin', epoch === undefined ? {} : { epoch });
  const reopenedAuthority = decision.action === 'recover_forward' ? 'cloudflare' : 'supabase';
  const reopenedEpoch = decision.epoch + 1;
  if (
    state.fenced
      ? state.epoch !== decision.epoch
      : state.epoch !== reopenedEpoch || state.authority !== reopenedAuthority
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
    const reopened = await request('reopen', { epoch: decision.epoch });
    if (reopened.authority !== 'supabase' || reopened.fenced || reopened.epoch !== reopenedEpoch)
      throw new Error('Rollback did not verify the reopened legacy authority');
    return { decision, state: reopened, replay: await replay() };
  } else if (decision.action === 'recover_forward' && resumeProof) {
    const resumed = await request('recover-forward', { proof: resumeProof, epoch: decision.epoch });
    if (resumed.authority !== 'cloudflare' || resumed.fenced || resumed.epoch !== reopenedEpoch)
      throw new Error('Rollback did not verify the resumed Cloudflare authority');
    return { decision, state: resumed };
  } else if (decision.action === 'recover_forward' && state.fenced) {
    return { decision, state };
  } else if (
    decision.action === 'recover_forward' &&
    state.authority === 'cloudflare' &&
    state.epoch === reopenedEpoch
  ) {
    // A rerun after --resume-cloudflare finds Cloudflare already reopened: report it.
    return { decision, state };
  } else {
    throw new Error('Rollback is fenced pending reconciliation');
  }
}

export const runPreviewRollback = runRollback;

const usage =
  'Usage: node cutover-rollback.mjs --origin https://APP_ORIGIN OPERATOR_TOKEN_FILE ' +
  '[--epoch FENCED_EPOCH] [--interrupt-after-fence | --resume-cloudflare VERIFIED_PROOF]\n' +
  '   or: node cutover-rollback.mjs --preview ID SCENARIO OPERATOR_TOKEN_FILE ' +
  '[--interrupt-after-fence | --resume-cloudflare VERIFIED_PROOF]';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [target, ...args] = process.argv.slice(2);
  let request;
  let tokenFile;
  let rest;
  let epoch;
  let replay;
  if (target === '--origin') {
    const [origin, file, ...options] = args;
    if (!URL.canParse(origin ?? '') || new URL(origin).protocol !== 'https:' || !file)
      throw new Error(usage);
    if (options[0] === '--epoch') {
      epoch = Number(options[1]);
      options.splice(0, 2);
      if (!Number.isSafeInteger(epoch) || epoch < 1) throw new Error(usage);
    }
    tokenFile = file;
    rest = options;
    // The held webhook inbox replays through the recover-webhooks cron under the reopened authority.
    replay = () => undefined;
    request = (step, details) =>
      readFile(file, 'utf8').then(token =>
        operatorRollbackRequest(new URL(origin).origin, token.trim(), step, details)
      );
  } else if (target === '--preview') {
    const [id, scenario, file, ...options] = args;
    if (!/^[a-f0-9-]{36}$/.test(id ?? '') || !scenarios.includes(scenario) || !file)
      throw new Error(usage);
    tokenFile = file;
    rest = options;
    request = (step, details) =>
      readFile(file, 'utf8').then(token =>
        previewRollbackRequest(token.trim(), id, scenario, step, details)
      );
  } else {
    throw new Error(usage);
  }
  const [fault, resumeProof] = rest;
  if (
    !tokenFile ||
    (fault && !['--interrupt-after-fence', '--resume-cloudflare'].includes(fault)) ||
    (fault === '--resume-cloudflare' && !resumeProof?.trim())
  )
    throw new Error(usage);
  const output = await runRollback(request, {
    ...(replay && { replay }),
    epoch,
    interruptAfterFence: fault === '--interrupt-after-fence',
    resumeProof: fault === '--resume-cloudflare' ? resumeProof : undefined,
  });
  console.log(JSON.stringify(output));
  if (target === '--origin')
    console.error(
      `Fenced epoch ${output.decision.epoch}. To rerun, pass --epoch ${output.decision.epoch}.`
    );
}
