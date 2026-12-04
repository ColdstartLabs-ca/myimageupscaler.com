import { AsyncLocalStorage } from 'node:async_hooks';
import application from '../../../worker.mjs';
import { serveFixture } from './fixture.mjs';

export * from '../../../worker.mjs';
const scope = new AsyncLocalStorage();
const realFetch = globalThis.fetch.bind(globalThis);
const fixtureHost = 'miu-supabase-exit-preview.jfurtado141.workers.dev';
const fixturePrefix = '/__preview/supabase';
const fixtureR2 = 'miu-supabase-exit-fixtures.r2.cloudflarestorage.com';

globalThis.fetch = async (input, init) => {
  const env = scope.getStore();
  if (!env) return realFetch(input, init);
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === fixtureHost && url.pathname.startsWith(fixturePrefix)) {
    return serveFixture(new Request(input, init), env);
  }
  if (url.hostname === fixtureR2) {
    if (
      url.pathname !== '/miu-private/saved/preview/gallery.webp' ||
      (init?.method ?? 'GET') !== 'GET'
    ) {
      return new Response(null, { status: 404 });
    }
    const object = await env.PREVIEW_R2.get('saved/preview/gallery.webp');
    if (!object) return new Response(null, { status: 404 });
    const headers = new Headers({ 'content-length': String(object.size) });
    object.writeHttpMetadata(headers);
    return new Response(object.body, { headers });
  }
  return realFetch(input, init);
};

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    return scope.run(env, async () => {
      let response;
      if (path.startsWith(fixturePrefix)) {
        response = await serveFixture(request, env);
      } else if (path === '/api/users/setup' && request.method === 'POST') {
        const user = await serveFixture(
          new Request(new URL(fixturePrefix + '/auth/v1/user', request.url), {
            headers: request.headers,
          }),
          env
        );
        response = user.ok ? Response.json({ success: true, setupStatus: 'complete' }) : user;
      } else if (path.startsWith('/api/') && !['GET', 'HEAD'].includes(request.method)) {
        response = Response.json(
          { error: 'Preview write path is disabled for this test' },
          { status: 405 }
        );
      } else {
        response = await application.fetch(request, env, ctx);
      }
      const headers = new Headers(response.headers);
      headers.set('X-Robots-Tag', 'noindex, nofollow');
      headers.set('X-MIU-Preview', 'supabase-exit');
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    });
  },
};
