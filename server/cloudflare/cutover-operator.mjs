// Operator endpoint for the application CutoverControl: status, fence + rollback decision,
// reopen Supabase, or recover forward on Cloudflare. It reads every epoch from the control
// state, so the same code serves any cutover epoch. It is served only while
// CUTOVER_OPERATOR_TOKEN is configured, and it sits outside the request gate so it works
// while writes are fenced.
const steps = new Set(['status', 'begin', 'reopen', 'recover-forward', 'unsettled', 'settle']);

async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

// Hash both sides so the comparison length never depends on the secret.
export async function isOperator(request, token) {
  if (!token) return false;
  const [given, expected] = await Promise.all([
    digest(request.headers.get('authorization') ?? ''),
    digest('Bearer ' + token),
  ]);
  let difference = 0;
  for (let index = 0; index < expected.length; index++)
    difference |= given[index] ^ expected[index];
  return difference === 0;
}

function proofFor(prefix, body) {
  const proof = body.proof;
  if (typeof proof !== 'string' || !proof.trim() || proof.length > 200)
    throw new Error('Recovery proof is required');
  return prefix + proof;
}

export async function operateCutover(control, { step, epoch, proof, after, operationId, outcome }) {
  const state = await control.status();
  if (step === 'status') return state;
  // List the unsettled leases (100 per page, pass `after` for the next page) and settle a verified
  // legacy one while fenced; the settled lease is gone from the next list.
  if (step === 'unsettled')
    return {
      unsettled: state.unsettled,
      leases: await control.unsettledWrites(String(after ?? '')),
    };
  if (step === 'settle')
    return control.settleLegacyWrite(
      operationId,
      outcome,
      proofFor('Settled legacy write: ', { proof })
    );
  if (step === 'begin') {
    // Always fence the current epoch unless the operator names one. A rerun passes the epoch the
    // first run fenced, which returns the recorded decision.
    const decision = await control.beginRollback(epoch ?? state.epoch);
    return { decision, state: await control.status() };
  }
  if (!Number.isSafeInteger(epoch) || epoch < 1) throw new Error('Fenced epoch is required');
  if (step === 'reopen') {
    return control.activate('supabase', epoch, 'Rollback reopen at epoch ' + epoch);
  }
  // The operator verified the open and uncertain writes, so they settle as committed.
  const recovered = proofFor('Recovered forward: ', { proof });
  // Each settled lease leaves the list, so the first page is the next page.
  for (let leases = await control.unsettledWrites(); leases.length; ) {
    for (const lease of leases)
      await control.finishWrite(lease.operationId, 'committed', recovered);
    leases = await control.unsettledWrites();
  }
  return control.activate('cloudflare', epoch, recovered);
}

export async function handleCutoverOperator(request, env) {
  if (request.method !== 'POST' || !env.CUTOVER_OPERATOR_TOKEN || !env.CUTOVER_CONTROL)
    return new Response(null, { status: 404 });
  if (!(await isOperator(request, env.CUTOVER_OPERATOR_TOKEN)))
    return new Response(null, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!steps.has(body?.step)) return new Response(null, { status: 400 });
  try {
    return Response.json(await operateCutover(env.CUTOVER_CONTROL.getByName('application'), body), {
      headers: { 'cache-control': 'no-store' },
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 409 });
  }
}
