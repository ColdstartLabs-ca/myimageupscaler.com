import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const origin = 'https://miu-supabase-exit-preview.jfurtado141.workers.dev';
const scenarios = ['pre-write', 'confirmed', 'ambiguous'];

export async function previewRollbackRequest(token, id, scenario, step) {
  const response = await fetch(origin + '/__preview/rollback-drill', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ id, scenario, step }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(`Rollback ${step} failed (${response.status}): ${data?.error ?? 'no details'}`);
  return data;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [target, id, scenario, tokenFile, fault] = process.argv.slice(2);
  if (
    target !== '--preview' ||
    !/^[a-f0-9-]{36}$/.test(id ?? '') ||
    !scenarios.includes(scenario) ||
    !tokenFile ||
    (fault && fault !== '--interrupt-after-fence')
  ) {
    throw new Error('Usage: node cutover-rollback.mjs --preview ID SCENARIO OPERATOR_TOKEN_FILE');
  }
  const token = (await readFile(tokenFile, 'utf8')).trim();
  const request = step => previewRollbackRequest(token, id, scenario, step);
  const { decision, state } = await request('begin');
  if (
    decision.epoch !== 2 ||
    (!state.fenced && (state.epoch !== 3 || state.authority !== 'supabase'))
  )
    throw new Error('Rollback did not verify a fenced epoch or an already-completed reversal');

  if (fault === '--interrupt-after-fence') {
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
    const replay = await request('replay');
    console.log(JSON.stringify({ decision, state: reopened, replay }));
  } else if (decision.action === 'recover_forward' && state.fenced) {
    console.log(JSON.stringify({ decision, state }));
  } else {
    throw new Error('Rollback is fenced pending reconciliation');
  }
}
