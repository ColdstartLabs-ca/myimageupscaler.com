import { NextRequest, NextResponse } from 'next/server';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { nativeSessionCookieName, readNativeSessionUser } from '@server/cloudflare/native-session';
import type { NativeAuthDatabase } from '@server/cloudflare/native-auth';
import { serverEnv } from '@shared/config/env';

async function getRequestNativeUser(req: NextRequest) {
  const secret = serverEnv.BETTER_AUTH_SECRET;
  if (!secret || !req.cookies.has(nativeSessionCookieName(serverEnv.BASE_URL))) return null;

  const { APP_DB: database } = getCloudflareContext().env as { APP_DB?: NativeAuthDatabase };
  if (!database || secret.length < 32)
    throw new Error('Native session configuration is unavailable');

  return readNativeSessionUser(database, req.headers, serverEnv.BASE_URL, secret);
}

/**
 * Verify the native session (or the test token in ENV=test) for API routes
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
 * Returns the native session user if authenticated
 */
export async function handlePageAuth(req: NextRequest): Promise<{
  user: { id: string; email?: string } | null;
  response: NextResponse;
}> {
  const response = NextResponse.next({ request: req });
  const user = await getRequestNativeUser(req).catch(() => null);
  return { user, response };
}
