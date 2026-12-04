import { getCloudflareContext } from '@opennextjs/cloudflare';
import { readVerifiedLegacySessionId } from '@server/cloudflare/legacy-auth';
import { createNativeAuth, type NativeAuthDatabase } from '@server/cloudflare/native-auth';
import { serverEnv } from '@shared/config/env';

async function handle(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  const origin = new URL(serverEnv.BASE_URL).origin;
  const noStore = { 'cache-control': 'private, no-store' };
  const secret = serverEnv.BETTER_AUTH_SECRET;
  const bridge = request.method === 'POST' && path === '/api/auth/bridge';
  const allow =
    bridge ||
    (request.method === 'GET' && path === '/api/auth/get-session') ||
    (request.method === 'POST' && ['/api/auth/sign-in/email', '/api/auth/sign-out'].includes(path));
  if (!secret || !allow) return new Response(null, { status: 404, headers: noStore });
  if (request.method === 'POST' && request.headers.get('origin') !== origin) {
    return Response.json({ error: 'Invalid request origin' }, { status: 403, headers: noStore });
  }

  const { APP_DB: database } = getCloudflareContext().env as { APP_DB?: NativeAuthDatabase };
  if (!database || secret.length < 32) {
    return Response.json(
      { error: 'Authentication unavailable' },
      { status: 503, headers: noStore }
    );
  }
  const auth = createNativeAuth(database, origin, secret);
  let response: Response;
  if (bridge) {
    const userId = request.headers.get('x-user-id');
    const email = request.headers.get('x-user-email');
    const legacySessionId = userId
      ? readVerifiedLegacySessionId(request.headers.get('authorization'), userId)
      : null;
    if (!userId || !email || !legacySessionId) {
      return Response.json(
        { error: 'Verified legacy identity required' },
        {
          status: 401,
          headers: noStore,
        }
      );
    }
    response = await auth.api.bridgeLegacySession({
      asResponse: true,
      body: { userId, email, legacySessionId },
      headers: request.headers,
    });
  } else {
    response = await auth.handler(request);
  }
  const headers = new Headers(response.headers);
  headers.set('cache-control', noStore['cache-control']);
  if (bridge || !response.ok || path === '/api/auth/sign-out') {
    return new Response(response.body, { status: response.status, headers });
  }

  const body = await response.json();
  if (body) {
    delete body.token;
    if (body.session) delete body.session.token;
  }
  headers.delete('content-length');
  return Response.json(body, { status: response.status, headers });
}

export const dynamic = 'force-dynamic';
export const GET = handle;
export const POST = handle;
