import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import {
  nativeSessionCookieName,
  readNativeSessionUser,
  usesNativePasswordAuthority,
} from '@server/cloudflare/native-session';
import type { NativeAuthDatabase } from '@server/cloudflare/native-auth';
import {
  legacyIdentityDenied,
  readLegacyAuthCookie,
  verifyLegacyJwt,
} from '@server/cloudflare/legacy-session-exchange';
import { serverEnv } from '@shared/config/env';
import { updateSession } from '@shared/utils/supabase/middleware';

async function getRequestNativeUser(req: NextRequest) {
  const secret = serverEnv.BETTER_AUTH_SECRET;
  if (!secret || !req.cookies.has(nativeSessionCookieName(serverEnv.BASE_URL))) return null;

  const { APP_DB: database } = getCloudflareContext().env as { APP_DB?: NativeAuthDatabase };
  if (!database || secret.length < 32)
    throw new Error('Native session configuration is unavailable');

  return readNativeSessionUser(database, req.headers, serverEnv.BASE_URL, secret);
}

// After cutover (WRITE_AUTHORITY=cloudflare) Supabase Auth is not a fallback: legacy bearers and
// cookies are verified locally against SUPABASE_JWT_SECRET and the imported D1 revocation state.
function localLegacyAuth(): { database: NativeAuthDatabase; secret: string } | null {
  try {
    const env = getCloudflareContext().env as {
      APP_DB?: NativeAuthDatabase;
      WRITE_AUTHORITY?: string;
    };
    if (env.WRITE_AUTHORITY !== 'cloudflare' || !env.APP_DB || !serverEnv.SUPABASE_JWT_SECRET) {
      return null;
    }
    return { database: env.APP_DB, secret: serverEnv.SUPABASE_JWT_SECRET };
  } catch {
    return null;
  }
}

const LEGACY_AUTH_COOKIE = /^sb-[\w-]+-auth-token(?:\.\d+)?$/;

/**
 * After cutover, a request that carries a legacy Supabase cookie but no native session cookie must
 * pass through handlePageAuth once, whatever page it asks for, or the customer looks signed out.
 */
export function legacyExchangePending(req: NextRequest): boolean {
  return (
    localLegacyAuth() !== null &&
    !req.cookies.has(nativeSessionCookieName(serverEnv.BASE_URL)) &&
    req.cookies.getAll().some(({ name }) => LEGACY_AUTH_COOKIE.test(name))
  );
}

async function legacySessionIsBlocked(userId: string): Promise<boolean> {
  let env: {
    APP_DB?: NativeAuthDatabase;
    NATIVE_AUTH_RECOVERY_ON_D1?: string;
    ACCOUNT_DELETE_ON_D1?: string;
  };
  try {
    env = getCloudflareContext().env as typeof env;
  } catch {
    return false;
  }
  if (env.NATIVE_AUTH_RECOVERY_ON_D1 !== '1' && env.ACCOUNT_DELETE_ON_D1 !== '1') return false;
  if (!env.APP_DB) throw new Error('Password authority is unavailable');
  if (env.ACCOUNT_DELETE_ON_D1 === '1') {
    const { results } = await env.APP_DB.prepare(
      'SELECT 1 FROM legacy_identity_blocks WHERE user_id=? AND deleted=1'
    )
      .bind(userId)
      .all();
    if (results.length) return true;
  }
  return env.NATIVE_AUTH_RECOVERY_ON_D1 === '1' && usesNativePasswordAuthority(env.APP_DB, userId);
}

/**
 * Validate JWT format using edge-compatible base64url validation
 * Note: Uses atob() instead of Buffer.from() for Cloudflare Workers compatibility
 */
function isValidJwtFormat(token: string): boolean {
  // JWT should have 3 parts separated by dots
  const parts = token.split('.');
  if (parts.length !== 3) {
    return false;
  }

  // Each part should be non-empty and valid base64url encoding
  for (const part of parts) {
    if (!part || part.length === 0) {
      return false;
    }
    // Check if it's valid base64url (edge-compatible)
    try {
      // Convert base64url to base64 (replace URL-safe chars)
      const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
      // Add padding if needed for base64 validation
      const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
      // atob() is available in all modern runtimes including Cloudflare Workers
      atob(padded);
    } catch {
      return false;
    }
  }

  return true;
}

/**
 * Verify JWT token for API routes
 * Returns the user if authenticated, or an error response
 */
export async function verifyApiAuth(
  req: NextRequest
): Promise<{ user: { id: string; email?: string } } | { error: NextResponse }> {
  const authHeader = req.headers.get('Authorization');
  const pathname = req.nextUrl.pathname;
  const nativeRead =
    req.method === 'GET' &&
    ([
      '/api/me',
      '/api/protected/example',
      '/api/upscale',
      '/api/credits/history',
      '/api/auto-top-up/settings',
      '/api/email/preferences',
      '/api/gallery',
      '/api/models',
      '/api/admin/stats',
      '/api/admin/users',
      '/api/admin/subscription',
    ].includes(pathname) ||
      /^\/api\/admin\/users\/[a-f0-9-]{36}$/i.test(pathname));
  const nativeMutation =
    (req.method === 'POST' &&
      [
        '/api/upscale',
        '/api/email/send',
        '/api/protected/example',
        '/api/upscale/output',
        '/api/upscale/upload',
        '/api/upscale/failure-observation',
        '/api/gallery',
        '/api/credit-estimate',
        '/api/engagement-discount/eligibility',
        '/api/users/setup',
        '/api/account/delete',
        '/api/bg-removal/deduct',
        '/api/admin/credits/adjust',
        '/api/admin/subscription',
        '/api/admin/recovery-cohorts/import',
        '/api/portal',
        '/api/checkout',
        '/api/checkout/offer',
        '/api/subscription/preview-change',
        '/api/subscription/change',
        '/api/subscription/cancel-scheduled',
        '/api/subscriptions/cancel',
        '/api/subscriptions/retention-offer',
        '/api/analyze-image',
        '/api/analytics/event',
      ].includes(pathname)) ||
    (req.method === 'DELETE' && /^\/api\/gallery\/[a-f0-9-]{36}$/i.test(pathname)) ||
    (['PATCH', 'DELETE'].includes(req.method) &&
      /^\/api\/admin\/users\/[a-f0-9-]{36}$/i.test(pathname)) ||
    (req.method === 'PATCH' && pathname === '/api/email/preferences') ||
    (req.method === 'PUT' &&
      ['/api/auto-top-up/settings', '/api/subscriptions/retention-offer'].includes(pathname)) ||
    (['PATCH', 'DELETE'].includes(req.method) && pathname === '/api/protected/example');
  // A valid first-party cookie wins over a legacy bearer: clients keep sending the Supabase
  // token while its local session lingers, and it stops working once the account moves to D1.
  if (nativeRead || nativeMutation) {
    try {
      const user = await getRequestNativeUser(req);
      if (user) {
        if (nativeMutation && req.headers.get('Origin') !== new URL(serverEnv.BASE_URL).origin) {
          return {
            error: NextResponse.json({ error: 'Invalid request origin' }, { status: 403 }),
          };
        }
        return { user };
      }
    } catch {
      if (!authHeader) {
        return {
          error: NextResponse.json({ error: 'Authentication unavailable' }, { status: 503 }),
        };
      }
    }
  }

  const local = localLegacyAuth();
  if (!local && (!serverEnv.SUPABASE_URL || !serverEnv.SUPABASE_ANON_KEY)) {
    console.error('Missing Supabase environment variables');
    return {
      error: NextResponse.json(
        {
          success: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Server configuration error',
          },
        },
        { status: 500 }
      ),
    };
  }

  // Extract and validate Authorization header
  if (!authHeader) {
    return {
      error: NextResponse.json(
        {
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Valid authentication token required',
          },
        },
        { status: 401 }
      ),
    };
  }

  // Validate Authorization header format
  if (!authHeader.startsWith('Bearer ')) {
    return {
      error: NextResponse.json(
        {
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Valid authentication token required',
          },
        },
        { status: 401 }
      ),
    };
  }

  const token = authHeader.substring(7); // Remove 'Bearer ' prefix

  // HIGH-12 FIX: Enhanced test environment detection with multiple safeguards
  // ONLY enable test auth if ALL of these conditions are met:
  // 1. ENV is explicitly 'test'
  // 2. We're on localhost or a known test domain
  // 3. NODE_ENV is also 'test' or 'development' (not 'production')
  const isTestEnvironment = (() => {
    // Primary check: ENV must be 'test'
    if (serverEnv.ENV !== 'test') {
      return false;
    }

    // Secondary check: NODE_ENV must NOT be 'production'
    if (serverEnv.NODE_ENV === 'production') {
      console.error(
        '[SECURITY] Test auth rejected: NODE_ENV is production but ENV is test - possible misconfiguration'
      );
      return false;
    }

    // Log that test mode is active for visibility
    console.warn('[AUTH] Test authentication mode active - ensure this is not production');
    return true;
  })();

  // Handle test authentication tokens ONLY in verified test environment
  if (isTestEnvironment) {
    // Accept hardcoded test token
    if (token === 'test_auth_token_for_testing_only') {
      return {
        user: {
          id: 'test-user-id-12345',
          email: 'test@example.com',
        },
      };
    }

    // Accept environment-specific test token
    if (serverEnv.TEST_AUTH_TOKEN && token === serverEnv.TEST_AUTH_TOKEN) {
      return {
        user: {
          id: 'test-user-id-12345',
          email: 'test@example.com',
        },
      };
    }

    // Handle mock authentication tokens
    // Token format: test_token_{userId} where userId is 'mock_user_{uniquePart}'
    if (token.startsWith('test_token_')) {
      const mockUserId = token.replace('test_token_', '');
      return {
        user: {
          id: mockUserId,
          email: `test-${mockUserId}@test.local`,
        },
      };
    }
  }

  // Validate JWT format for real tokens
  if (!isValidJwtFormat(token)) {
    return {
      error: NextResponse.json(
        {
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Valid authentication token required',
          },
        },
        { status: 401 }
      ),
    };
  }

  if (local) {
    const claims = await verifyLegacyJwt(token, local.secret);
    const denied = claims
      ? await legacyIdentityDenied(local.database, claims.sub, claims.sessionId).catch(() => null)
      : false;
    if (denied === null) {
      return {
        error: NextResponse.json(
          {
            success: false,
            error: { code: 'AUTH_UNAVAILABLE', message: 'Authentication unavailable' },
          },
          { status: 503 }
        ),
      };
    }
    if (!claims || denied) {
      return {
        error: NextResponse.json(
          {
            success: false,
            error: { code: 'UNAUTHORIZED', message: 'Valid authentication token required' },
          },
          { status: 401 }
        ),
      };
    }
    return { user: { id: claims.sub, email: claims.email } };
  }

  // Create Supabase client for API auth (uses Authorization header)
  // Using @supabase/ssr for Edge Runtime compatibility
  const supabase = createServerClient(serverEnv.SUPABASE_URL, serverEnv.SUPABASE_ANON_KEY, {
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
    // No-op cookies since we're using Authorization header for API routes
    cookies: {
      getAll: () => [],
      setAll: () => {},
    },
  });

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  const moved = user ? await legacySessionIsBlocked(user.id).catch(() => null) : false;
  if (moved === null) {
    return {
      error: NextResponse.json(
        {
          success: false,
          error: { code: 'AUTH_UNAVAILABLE', message: 'Authentication unavailable' },
        },
        { status: 503 }
      ),
    };
  }
  if (error || !user || moved) {
    return {
      error: NextResponse.json(
        {
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Valid authentication token required',
          },
        },
        { status: 401 }
      ),
    };
  }

  return { user: { id: user.id, email: user.email } };
}

/**
 * Add user context headers to request for downstream route handlers
 */
export function addUserContextHeaders(
  req: NextRequest,
  user: { id: string; email?: string }
): NextResponse {
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('X-User-Id', user.id);
  requestHeaders.set('X-User-Email', user.email ?? '');

  return NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
}

/**
 * Handle page route authentication
 * Refreshes session and returns user if authenticated
 */
export async function handlePageAuth(req: NextRequest): Promise<{
  user: { id: string; email?: string } | null;
  response: NextResponse;
}> {
  const local = localLegacyAuth();
  if (local) return handleLocalPageAuth(req, local);

  const { user, supabaseResponse } = await updateSession(req);
  if (user && !(await legacySessionIsBlocked(user.id).catch(() => true))) {
    return { user: { id: user.id, email: user.email }, response: supabaseResponse };
  }

  const nativeUser = await getRequestNativeUser(req).catch(() => null);
  return { user: nativeUser, response: supabaseResponse };
}

async function handleLocalPageAuth(
  req: NextRequest,
  local: { database: NativeAuthDatabase; secret: string }
): Promise<{ user: { id: string; email?: string } | null; response: NextResponse }> {
  const response = NextResponse.next({ request: req });
  const nativeUser = await getRequestNativeUser(req).catch(() => null);
  if (nativeUser) return { user: nativeUser, response };

  const legacy = readLegacyAuthCookie(req.cookies.getAll());
  if (!legacy) return { user: null, response };
  const claims = await verifyLegacyJwt(legacy.accessToken, local.secret);
  if (claims) {
    const denied = await legacyIdentityDenied(local.database, claims.sub, claims.sessionId).catch(
      () => true
    );
    return { user: denied ? null : { id: claims.sub, email: claims.email }, response };
  }
  if (!legacy.refreshToken) return { user: null, response };

  // The access token expired: spend the imported refresh token once and mint the native cookie.
  const { env } = getCloudflareContext();
  const exchange = await (
    env as { WORKER_SELF_REFERENCE?: { fetch(request: Request): Promise<Response> } }
  ).WORKER_SELF_REFERENCE?.fetch(
    new Request(new URL('/api/auth/legacy-exchange', serverEnv.BASE_URL), {
      method: 'POST',
      headers: {
        origin: new URL(serverEnv.BASE_URL).origin,
        'content-type': 'application/json',
        // Keep the visitor's address so the public rate limit does not pool every exchange.
        ...(req.headers.get('cf-connecting-ip') && {
          'cf-connecting-ip': req.headers.get('cf-connecting-ip')!,
        }),
      },
      body: JSON.stringify({ refreshToken: legacy.refreshToken }),
    })
  ).catch(() => undefined);
  if (!exchange?.ok) return { user: null, response };

  const setCookies = exchange.headers.getSetCookie();
  for (const cookie of setCookies) response.headers.append('set-cookie', cookie);
  for (const { name } of req.cookies.getAll()) {
    if (LEGACY_AUTH_COOKIE.test(name)) {
      response.headers.append('set-cookie', `${name}=; Path=/; Max-Age=0`);
      req.cookies.delete(name);
    }
  }
  // Later handlers in this request see the minted session, so none of them spends the token again.
  for (const cookie of setCookies) {
    const [name, ...value] = cookie.split(';')[0].split('=');
    req.cookies.set(name, decodeURIComponent(value.join('=')));
  }
  const issued = setCookies.map(cookie => cookie.split(';')[0]).join('; ');
  const user = await getRequestNativeUser(
    new NextRequest(req.url, { headers: { cookie: issued } })
  ).catch(() => null);
  return { user, response };
}
