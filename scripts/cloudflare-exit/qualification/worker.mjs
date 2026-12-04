import { qualifyLogin, seedAuthFixture } from './auth.mjs';
import { financeRequest, validFinanceRequest } from './finance.mjs';
import { createD1Finance, readD1Ledger } from './d1-only.mjs';

export { Finance } from './finance.mjs';

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/health')
      return Response.json({ fixtureOnly: true, architecture: 'sqlite-do-d1' });
    if (
      !env.QUALIFICATION_TOKEN ||
      request.headers.get('authorization') !== `Bearer ${env.QUALIFICATION_TOKEN}`
    ) {
      return Response.json({ outcome: 'unauthorized' }, { status: 401 });
    }
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    if (path === '/auth/seed') return seedAuthFixture(env.QUALIFICATION_DB, request);
    if (path === '/auth/login') return qualifyLogin(env.QUALIFICATION_DB, request);
    if (path.startsWith('/finance/')) return financeRequest(request, env, path.split('/').at(-1));
    if (path.startsWith('/option-b/') && env.COMPARATOR_DB) {
      const operation = path.split('/').at(-1);
      const body = await request.json().catch(() => null);
      if (operation === 'flush' || !validFinanceRequest(operation, body)) {
        return Response.json({ outcome: 'invalid' }, { status: 400 });
      }
      if (operation === 'audit') {
        return Response.json(await readD1Ledger(env.COMPARATOR_DB, body.runId, body.after));
      }
      let d1Usage;
      const execute = createD1Finance(env.COMPARATOR_DB, body.runId, usage => {
        d1Usage = usage;
      });
      const result = await execute(operation, body);
      return Response.json(operation === 'account' ? { account: result } : { ...result, d1Usage });
    }
    return new Response(null, { status: 404 });
  },
};
