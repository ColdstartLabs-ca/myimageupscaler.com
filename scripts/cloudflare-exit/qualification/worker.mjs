import { qualifyLogin, seedAuthFixture } from './auth.mjs';
import { financeRequest } from './finance.mjs';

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
    if (path.startsWith('/finance/')) return financeRequest(request, env);
    return new Response(null, { status: 404 });
  },
};
