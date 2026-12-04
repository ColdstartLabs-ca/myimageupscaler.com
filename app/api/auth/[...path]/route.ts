import { getCloudflareContext } from '@opennextjs/cloudflare';
import { readVerifiedLegacySessionId } from '@server/cloudflare/legacy-auth';
import { createNativeAuth, type NativeAuthDatabase } from '@server/cloudflare/native-auth';
import { getEmailService } from '@server/services/email.service';
import { serverEnv } from '@shared/config/env';

async function handle(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  const origin = new URL(serverEnv.BASE_URL).origin;
  const noStore = { 'cache-control': 'private, no-store' };
  const secret = serverEnv.BETTER_AUTH_SECRET;
  const bridge = request.method === 'POST' && path === '/api/auth/bridge';
  const recoveryRoute =
    request.method === 'POST' &&
    ['/api/auth/request-password-reset', '/api/auth/reset-password'].includes(path);
  const allow =
    recoveryRoute ||
    bridge ||
    (request.method === 'GET' && path === '/api/auth/get-session') ||
    (request.method === 'POST' && ['/api/auth/sign-in/email', '/api/auth/sign-out'].includes(path));
  if (!secret || !allow) return new Response(null, { status: 404, headers: noStore });
  if (request.method === 'POST' && request.headers.get('origin') !== origin) {
    return Response.json({ error: 'Invalid request origin' }, { status: 403, headers: noStore });
  }

  const { env, ctx } = getCloudflareContext();
  const { APP_DB: database, NATIVE_AUTH_RECOVERY_ON_D1 } = env as {
    APP_DB?: NativeAuthDatabase;
    NATIVE_AUTH_RECOVERY_ON_D1?: string;
  };
  const recoveryEnabled = NATIVE_AUTH_RECOVERY_ON_D1 === '1';
  const browserRecoverySignIn =
    path === '/api/auth/sign-in/email' && request.headers.get('x-miu-recovery-sign-in') === '1';
  if ((recoveryRoute || browserRecoverySignIn) && !recoveryEnabled)
    return new Response(null, { status: 404, headers: noStore });
  if (!database || secret.length < 32) {
    return Response.json(
      { error: 'Authentication unavailable' },
      { status: 503, headers: noStore }
    );
  }
  const auth = createNativeAuth(
    database,
    origin,
    secret,
    recoveryEnabled
      ? {
          async send(user, resetUrl) {
            const result = await getEmailService().send({
              to: user.email,
              userId: user.id,
              template: 'password-reset',
              data: { userName: user.name, resetUrl },
            });
            if (!result.success) throw new Error('Password recovery delivery failed');
          },
          waitUntil: promise => ctx.waitUntil(promise),
        }
      : undefined
  );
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
