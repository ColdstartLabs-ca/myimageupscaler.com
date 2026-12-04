// Application-wide write fence: every mutating API request holds a CutoverControl lease
// for the authority this Worker version writes to, so promotion waits for in-flight writers
// and a version bound to the other authority cannot write after the switch.
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const GET_WRITERS = new Set([
  '/api/upscale',
  '/api/geo',
  '/api/email/click',
  '/api/engagement-discount/eligibility',
]);
// The Stripe inbox and its recovery hold their own leases. Native auth writes only D1.
const SELF_FENCED = /^\/api\/(webhooks\/stripe|cron\/recover-webhooks|auth)(\/|$)/;

export function isApplicationWrite(method, pathname) {
  if (!pathname.startsWith('/api/') || SELF_FENCED.test(pathname)) return false;
  return !READ_METHODS.has(method) || GET_WRITERS.has(pathname.replace(/\/$/, ''));
}

export async function gateApplicationWrite(request, env, ctx, handle) {
  const { pathname } = new URL(request.url);
  if (env.CUTOVER_WRITE_LEASES !== '1' || !isApplicationWrite(request.method, pathname)) {
    return handle(request, env, ctx);
  }
  const authority = env.WRITE_AUTHORITY === 'cloudflare' ? 'cloudflare' : 'supabase';
  const control = env.CUTOVER_CONTROL.getByName('application');
  // ponytail: one settled lease row per write request; prune settled rows if the cutover window grows past days.
  const operationId = 'request:' + crypto.randomUUID();
  try {
    const state = await control.status();
    if (state.fenced || state.authority !== authority) throw new Error('Writes are fenced');
    await control.acquireWrite(operationId, authority, state.epoch);
  } catch {
    return Response.json(
      {
        success: false,
        error: { code: 'WRITES_PAUSED', message: 'Writes are temporarily paused' },
      },
      { status: 503, headers: { 'retry-after': '3' } }
    );
  }

  const pending = [];
  const leasedCtx = new Proxy(ctx, {
    get(target, key) {
      if (key === 'waitUntil') {
        return promise => {
          pending.push(promise);
          target.waitUntil(promise);
        };
      }
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  let status = 'exception';
  try {
    const response = await handle(request, env, leasedCtx);
    status = response.status;
    return response;
  } finally {
    ctx.waitUntil(
      (async () => {
        for (let settled = 0; settled < pending.length; ) {
          const batch = pending.slice(settled);
          settled = pending.length;
          await Promise.allSettled(batch);
        }
        // A 4xx rejected the request before it wrote, so it aborts. Any other finished
        // request may have written, so it commits. A Worker that dies first leaves the
        // lease active, which keeps promotion closed.
        // ponytail: trusts handlers to reject before writing; mark a handler uncertain itself
        // if it ever writes and then returns 4xx.
        const rejected = typeof status === 'number' && status >= 400 && status < 500;
        await control.finishWrite(
          operationId,
          rejected ? 'aborted' : 'committed',
          `${request.method} ${pathname} ${status}`
        );
      })().catch(error => console.error('Cutover write lease did not settle', operationId, error))
    );
  }
}
