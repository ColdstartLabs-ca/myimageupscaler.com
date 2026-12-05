// Authenticated import API for the production cutover: the handoff driver posts chunked
// replication batches here and reads back each source checkpoint to resume. It shares the
// operator token with the cutover endpoint and sits outside the request gate, so it works while
// writes are fenced. The appliers load lazily so a normal request never parses them.
//
//   POST /__operator/import  { source, batch }  -> 200 { result: 'applied' | 'replayed' }
//                                                  409 { error } on checkpoint mismatch or rejected rows
//                                                  400 on a bad body or unknown source
//   GET  /__operator/import?source=<source>     -> { position: <checkpoint string> | null }
import { isOperator } from './cutover-operator.mjs';

const withAuthority = (env, name) => {
  if (!name) throw new Error('Credit authority name is unavailable');
  return env.CREDIT_AUTHORITY.getByName(name);
};

// Batch shape per source:
//   checkpointed sources: { previousPosition, position, changes: [...], chunk?, chunks? }
//   auth.snapshot: { rows: [<auth user with identities>, ...], refresh?: true } (1-64 rows, no checkpoint).
//     Idempotent: a changed row fails the page. `refresh: true` (the post-fence rerun) overwrites instead.
//   auth.refresh_tokens.snapshot: { rows: [{ id, token_hash, user_id, session_id }, ...] }
//     (1-256 rows, idempotent; GET also returns the live token count for the parity check)
//   async.jobs: { rows: [<job from readInFlightAsyncJobs>, ...] } (1-64 rows, idempotent). Each job's
//     batch usage and lease go to the CreditAuthority, which must then own the job. Send it after the
//     final drain, because the authority reads the job's reservation from D1.
const appliers = {
  'public.account_state': async (env, batch) =>
    (await import('../../scripts/cloudflare-exit/account-snapshot.mjs')).applyAccountBatch(
      env.APP_DB,
      batch
    ),
  'public.credit_state': async (env, batch, name) =>
    (await import('../../scripts/cloudflare-exit/account-snapshot.mjs')).applyFinanceBatch(
      env.APP_DB,
      batch,
      withAuthority(env, name)
    ),
  'public.credit_balances': async (env, batch, name) =>
    (
      await import('../../scripts/cloudflare-exit/credit-balance-replication.mjs')
    ).applyCreditBalanceBatch(env.APP_DB, withAuthority(env, name), batch),
  'public.webhook_events': async (env, batch) =>
    (
      await import('../../scripts/cloudflare-exit/webhook-replication.mjs')
    ).applyWebhookReceiptBatch(env.APP_DB, batch),
  'auth.sessions.revocations': async (env, batch) =>
    (
      await import('../../scripts/cloudflare-exit/session-revocation-replication.mjs')
    ).applySessionRevocationBatch(env.APP_DB, batch),
  'auth.refresh_tokens': async (env, batch) =>
    (
      await import('../../scripts/cloudflare-exit/refresh-token-replication.mjs')
    ).applyRefreshTokenBatch(env.APP_DB, batch),
  'auth.users.blocks': async (env, batch) =>
    (
      await import('../../scripts/cloudflare-exit/identity-block-replication.mjs')
    ).applyIdentityBlockBatch(env.APP_DB, batch),
};
const snapshots = {
  'async.jobs': async (env, rows, name) => {
    const stub = withAuthority(env, name);
    const { adoptAsyncJobs } = await import('../../scripts/cloudflare-exit/async-job-adoption.mjs');
    await adoptAsyncJobs(rows, (method, ...args) => stub[method](...args));
  },
  'auth.snapshot': async (env, rows, name, batch) =>
    (await import('../../scripts/cloudflare-exit/auth-snapshot.mjs')).importAuthSnapshotPage(
      env.APP_DB,
      rows,
      { refresh: batch.refresh === true }
    ),
  'auth.refresh_tokens.snapshot': async (env, rows) =>
    (await import('../../scripts/cloudflare-exit/auth-snapshot.mjs')).importRefreshTokenPage(
      env.APP_DB,
      rows
    ),
};

const isText = value => typeof value === 'string' && value.length > 0;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Shared by the preview Worker so both surfaces run the same appliers. `authorityName` defaults to
// CUTOVER_IMPORT_AUTHORITY_NAME (set before promotion, while CREDIT_AUTHORITY_NAME must stay unset),
// then to the name the application resolves its CreditAuthority with.
export async function applyImport(
  env,
  source,
  batch,
  authorityName = env.CUTOVER_IMPORT_AUTHORITY_NAME ?? env.CREDIT_AUTHORITY_NAME
) {
  if (Object.hasOwn(snapshots, source)) {
    await snapshots[source](env, batch.rows, authorityName, batch);
    return 'applied';
  }
  return appliers[source](env, batch, authorityName);
}

// Every source takes at most one driver page: 64 changes or rows, 256 refresh tokens.
const maxItems = source => (source === 'auth.refresh_tokens.snapshot' ? 256 : 64);

function validBody(body) {
  const { source, batch } = body ?? {};
  if (!isObject(batch)) return false;
  if (Object.hasOwn(snapshots, source))
    return Array.isArray(batch.rows) && batch.rows.length <= maxItems(source);
  return (
    Object.hasOwn(appliers, source) &&
    isText(batch.previousPosition) &&
    isText(batch.position) &&
    Array.isArray(batch.changes) &&
    batch.changes.length <= maxItems(source)
  );
}

export async function handleCutoverImport(request, env) {
  if (!['GET', 'POST'].includes(request.method) || !env.CUTOVER_OPERATOR_TOKEN)
    return new Response(null, { status: 404 });
  if (!(await isOperator(request, env.CUTOVER_OPERATOR_TOKEN)))
    return new Response(null, { status: 401 });
  const headers = { 'cache-control': 'no-store' };

  if (request.method === 'GET') {
    const source = new URL(request.url).searchParams.get('source');
    if (!Object.hasOwn(appliers, source) && !Object.hasOwn(snapshots, source))
      return new Response(null, { status: 400 });
    const position = Object.hasOwn(appliers, source)
      ? ((await env.APP_DB.prepare('SELECT position FROM migration_checkpoints WHERE source = ?')
          .bind(source)
          .first('position')) ?? null)
      : null;
    if (source !== 'auth.refresh_tokens.snapshot') return Response.json({ position }, { headers });
    const liveTokens = await env.APP_DB.prepare(
      'SELECT count(*) AS n FROM legacy_refresh_token WHERE revoked = 0'
    ).first('n');
    return Response.json({ position, liveTokens }, { headers });
  }

  const body = await request.json().catch(() => null);
  if (!validBody(body)) return new Response(null, { status: 400 });
  try {
    return Response.json({ result: await applyImport(env, body.source, body.batch) }, { headers });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 409 });
  }
}
