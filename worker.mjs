import handler from './.open-next/worker.js';

export * from './.open-next/worker.js';
export { CreditAuthority } from './server/cloudflare/credit-authority.mjs';
export { CutoverControl } from './server/cloudflare/cutover-control.mjs';
import { handleCutoverOperator } from './server/cloudflare/cutover-operator.mjs';
import { handleCutoverImport } from './server/cloudflare/cutover-import.mjs';
import { gateApplicationWrite } from './server/cloudflare/cutover-request-gate.mjs';
import { handleSupportRepair } from './server/cloudflare/support-repair.mjs';

export default {
  async fetch(request, env, ctx) {
    // Outside the request gate on purpose: the operator must act while writes are fenced.
    if (new URL(request.url).pathname === '/__operator/cutover')
      return handleCutoverOperator(request, env);
    if (new URL(request.url).pathname === '/__operator/import')
      return handleCutoverImport(request, env);
    // Inside the gate: a support repair is an application write and must respect the fence.
    const response = await gateApplicationWrite(request, env, ctx, (...args) =>
      new URL(request.url).pathname === '/api/operator/support-repair'
        ? handleSupportRepair(request, env)
        : handler.fetch(...args)
    );
    const length = response.headers.get('content-length');
    if (
      !/^\/api\/gallery\/thumb\/[^/]+\/?$/.test(new URL(request.url).pathname) ||
      response.status !== 200 ||
      !response.body ||
      !/^image\//i.test(response.headers.get('content-type') ?? '') ||
      !/^[1-9]\d*$/.test(length ?? '') ||
      !Number.isSafeInteger(Number(length))
    ) {
      return response;
    }

    // OpenNext's generic stream loses the known byte length at the Worker boundary.
    const stream = new FixedLengthStream(Number(length));
    ctx.waitUntil(response.body.pipeTo(stream.writable));
    return new Response(stream.readable, response);
  },
};
