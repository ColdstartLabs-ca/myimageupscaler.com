import { getCloudflareContext } from '@opennextjs/cloudflare';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { configuredCreditAuthority } from '@server/cloudflare/credit-authority-binding';
import { readVerifiedLegacySessionId } from '@server/cloudflare/legacy-auth';
import { createNativeAuth, type NativeAuthDatabase } from '@server/cloudflare/native-auth';
import { getEmailService } from '@server/services/email.service';
import { clientEnv, serverEnv } from '@shared/config/env';

async function handle(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  const origin = new URL(serverEnv.BASE_URL).origin;
  const noStore = { 'cache-control': 'private, no-store' };
  const secret = serverEnv.BETTER_AUTH_SECRET;
  const bridge = request.method === 'POST' && path === '/api/auth/bridge';
  const legacyExchange = request.method === 'POST' && path === '/api/auth/legacy-exchange';
  const social = request.method === 'POST' && path === '/api/auth/sign-in/social';
  const callbackProvider =
    request.method === 'GET'
      ? /^\/api\/auth\/callback\/(google|facebook|microsoft)$/.exec(path)?.[1]
      : undefined;
  const recoveryRoute =
    request.method === 'POST' &&
    [
      '/api/auth/request-password-reset',
      '/api/auth/reset-password',
      '/api/auth/password/change',
    ].includes(path);
  const registrationRoute =
    request.method === 'POST' &&
    ['/api/auth/sign-up/email', '/api/auth/verify-email'].includes(path);
  const emailChangeRoute =
    request.method === 'POST' &&
    ['/api/auth/email/change', '/api/auth/email/confirm-change'].includes(path);
  const allow =
    emailChangeRoute ||
    registrationRoute ||
    recoveryRoute ||
    bridge ||
    legacyExchange ||
    social ||
    callbackProvider ||
    (request.method === 'GET' && path === '/api/auth/get-session') ||
    (request.method === 'POST' && ['/api/auth/sign-in/email', '/api/auth/sign-out'].includes(path));
  if (!secret || !allow) return new Response(null, { status: 404, headers: noStore });
  if (request.method === 'POST' && request.headers.get('origin') !== origin) {
    return Response.json({ error: 'Invalid request origin' }, { status: 403, headers: noStore });
  }

  const { env, ctx } = getCloudflareContext();
  const {
    APP_DB: database,
    NATIVE_AUTH_RECOVERY_ON_D1,
    NATIVE_AUTH_SIGNUP_ON_D1,
    NATIVE_OAUTH_ON_D1,
    WRITE_AUTHORITY,
  } = env as {
    APP_DB?: NativeAuthDatabase;
    NATIVE_AUTH_RECOVERY_ON_D1?: string;
    NATIVE_AUTH_SIGNUP_ON_D1?: string;
    NATIVE_OAUTH_ON_D1?: string;
    WRITE_AUTHORITY?: string;
  };
  const recoveryEnabled = NATIVE_AUTH_RECOVERY_ON_D1 === '1';
  const registrationEnabled = NATIVE_AUTH_SIGNUP_ON_D1 === '1';
  const emailChangeEnabled = recoveryEnabled && registrationEnabled;
  const browserRecoverySignIn =
    path === '/api/auth/sign-in/email' && request.headers.get('x-miu-recovery-sign-in') === '1';
  if (
    (legacyExchange && WRITE_AUTHORITY !== 'cloudflare') ||
    (recoveryRoute && !recoveryEnabled) ||
    (registrationRoute && !registrationEnabled) ||
    (emailChangeRoute && !emailChangeEnabled) ||
    (browserRecoverySignIn && !recoveryEnabled && !registrationEnabled)
  )
    return new Response(null, { status: 404, headers: noStore });
  if (!database || secret.length < 32) {
    return Response.json(
      { error: 'Authentication unavailable' },
      { status: 503, headers: noStore }
    );
  }
  const providers =
    NATIVE_OAUTH_ON_D1 === '1'
      ? {
          ...(clientEnv.GOOGLE_CLIENT_ID &&
            serverEnv.GOOGLE_CLIENT_SECRET && {
              google: {
                clientId: clientEnv.GOOGLE_CLIENT_ID,
                clientSecret: serverEnv.GOOGLE_CLIENT_SECRET,
                disableSignUp: !registrationEnabled,
              },
            }),
          ...(clientEnv.FACEBOOK_CLIENT_ID &&
            serverEnv.FACEBOOK_CLIENT_SECRET && {
              facebook: {
                clientId: clientEnv.FACEBOOK_CLIENT_ID,
                clientSecret: serverEnv.FACEBOOK_CLIENT_SECRET,
                disableSignUp: true,
              },
            }),
          ...(clientEnv.AZURE_CLIENT_ID &&
            serverEnv.AZURE_CLIENT_SECRET &&
            serverEnv.AZURE_TENANT_ID && {
              microsoft: {
                clientId: clientEnv.AZURE_CLIENT_ID,
                clientSecret: serverEnv.AZURE_CLIENT_SECRET,
                tenantId: serverEnv.AZURE_TENANT_ID,
                disableProfilePhoto: true,
                disableSignUp: true,
              },
            }),
        }
      : undefined;
  if (
    (social && !providers) ||
    (callbackProvider && !Object.hasOwn(providers ?? {}, callbackProvider))
  )
    return new Response(null, { status: 404, headers: noStore });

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
      : undefined,
    registrationEnabled
      ? {
          async send(user, verificationUrl) {
            const result = await getEmailService().send({
              to: user.email,
              userId: user.id,
              template: 'email-verification',
              data: { userName: user.name, verificationUrl },
            });
            if (!result.success) throw new Error('Email verification delivery failed');
          },
          async sendEmailChange(user, verificationUrl, emailChangeStage) {
            const result = await getEmailService().send({
              to: user.email,
              userId: user.id,
              template: 'email-change',
              data: { userName: user.name, verificationUrl, emailChangeStage },
            });
            if (!result.success) throw new Error('Email change delivery failed');
          },
          async provision(user) {
            const preferences = configuredApplicationDatabase('EMAIL_PREFERENCES_ON_D1');
            const now = new Date().toISOString();
            const [_, projection] = await database.batch([
              database
                .prepare(
                  'INSERT INTO profiles (id, created_at, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING'
                )
                .bind(user.id, user.createdAt.toISOString(), now),
              database
                .prepare('SELECT 1 FROM credit_balance_projection WHERE user_id = ?')
                .bind(user.id),
              ...(preferences
                ? [
                    database
                      .prepare(
                        `INSERT INTO email_preferences (user_id, created_at, updated_at)
                         VALUES (?, ?, ?) ON CONFLICT(user_id) DO NOTHING`
                      )
                      .bind(user.id, now, now),
                  ]
                : []),
            ]);
            if (projection.results.length) return;
            const binding = configuredCreditAuthority<{
              importBalances(
                userId: string,
                subscription: number,
                purchased: number
              ): Promise<void>;
            }>();
            if (!binding) throw new Error('Account setup is unavailable');
            await binding.authority.importBalances(user.id, 0, 0);
          },
          waitUntil: promise => ctx.waitUntil(promise),
        }
      : undefined,
    providers
  );
  let response: Response;
  if (social) {
    const body = await request.json().catch(() => null);
    const provider = body?.provider;
    if (typeof provider !== 'string' || !Object.hasOwn(providers ?? {}, provider))
      return Response.json(
        { error: 'OAuth provider unavailable' },
        { status: 404, headers: noStore }
      );
    const returnTo =
      typeof body?.returnTo === 'string' && body.returnTo.length <= 2048 ? body.returnTo : '/';
    if (
      !URL.canParse(returnTo, origin) ||
      !returnTo.startsWith('/') ||
      returnTo.includes('\\') ||
      new URL(returnTo, origin).origin !== origin
    )
      return Response.json({ error: 'Invalid return URL' }, { status: 400, headers: noStore });
    response = await auth.api.signInSocial({
      asResponse: true,
      headers: request.headers,
      body: {
        provider,
        callbackURL: new URL(returnTo, origin).href,
        errorCallbackURL: origin + '/?authError=oauth',
        disableRedirect: true,
      },
    });
  } else if (bridge) {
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
  } else if (legacyExchange) {
    // Spends the one-time refresh token imported from Supabase Auth; the token never reaches a log.
    const body = await request.json().catch(() => null);
    const refreshToken = body?.refreshToken;
    if (typeof refreshToken !== 'string' || !refreshToken || refreshToken.length > 512) {
      return Response.json({ error: 'Invalid refresh token' }, { status: 400, headers: noStore });
    }
    response = await auth.api.exchangeLegacyRefresh({
      asResponse: true,
      body: { refreshToken },
      headers: request.headers,
    });
  } else if (path === '/api/auth/verify-email') {
    const payload = await request.json().catch(() => null);
    const token = payload?.token;
    if (
      typeof token !== 'string' ||
      token.length > 4096 ||
      !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)
    ) {
      return Response.json(
        { error: 'Invalid verification link' },
        { status: 400, headers: noStore }
      );
    }
    response = await auth.api.verifyEmail({
      query: { token },
      asResponse: true,
      headers: request.headers,
    });
  } else {
    response = await auth.handler(request);
  }
  const headers = new Headers(response.headers);
  headers.set('cache-control', noStore['cache-control']);
  if (legacyExchange && response.ok) {
    // Readable marker so the browser knows to ask /api/me; the session cookie itself is HttpOnly.
    headers.append(
      'set-cookie',
      `miu_native_session=1; Path=/; Max-Age=2592000; SameSite=Lax${origin.startsWith('https:') ? '; Secure' : ''}`
    );
  }
  if (
    bridge ||
    legacyExchange ||
    social ||
    callbackProvider ||
    !response.ok ||
    path === '/api/auth/sign-out'
  ) {
    return new Response(response.body, { status: response.status, headers });
  }

  if (path === '/api/auth/sign-up/email')
    return Response.json({ success: true }, { headers: noStore });

  const body = await response.json();
  if (body) {
    delete body.token;
    if (body.session) {
      delete body.session.token;
      if (path === '/api/auth/get-session' && emailChangeEnabled) body.emailChangeEnabled = true;
    }
  }
  headers.delete('content-length');
  return Response.json(body, { status: response.status, headers });
}

export const dynamic = 'force-dynamic';
export const GET = handle;
export const POST = handle;
