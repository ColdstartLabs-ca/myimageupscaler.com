import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readNativeSessionUser: vi.fn(),
  updateSession: vi.fn(),
  selfFetch: vi.fn(),
  denied: false,
  env: {} as Record<string, unknown>,
}));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: mocks.env }),
}));
vi.mock('@server/cloudflare/native-session', () => ({
  nativeSessionCookieName: () => 'better-auth.session_token',
  readNativeSessionUser: mocks.readNativeSessionUser,
  usesNativePasswordAuthority: vi.fn().mockResolvedValue(false),
}));
vi.mock('@supabase/ssr', () => ({ createServerClient: vi.fn() }));
vi.mock('@shared/utils/supabase/middleware', () => ({ updateSession: mocks.updateSession }));
vi.mock('@shared/config/env', () => ({
  serverEnv: {
    BASE_URL: 'http://localhost:3000',
    BETTER_AUTH_SECRET: 'x'.repeat(32),
    SUPABASE_JWT_SECRET: 'a-synthetic-jwt-secret-for-tests-only',
  },
}));

import { handlePageAuth } from '@lib/middleware/auth';

const SECRET = 'a-synthetic-jwt-secret-for-tests-only';
const SUB = '11111111-1111-4111-8111-111111111111';
const SESSION = '22222222-2222-4222-8222-222222222222';
const b64 = (value: string | Uint8Array) => Buffer.from(value).toString('base64url');

async function jwt(exp: number) {
  const input = `${b64(JSON.stringify({ alg: 'HS256' }))}.${b64(
    JSON.stringify({
      sub: SUB,
      session_id: SESSION,
      email: 'legacy@example.test',
      aud: 'authenticated',
      exp,
    })
  )}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(input));
  return `${input}.${b64(new Uint8Array(signature))}`;
}

async function pageRequest(exp: number | null) {
  const value =
    exp === null
      ? null
      : 'base64-' +
        b64(JSON.stringify({ access_token: await jwt(exp), refresh_token: 'refresh-12chars' }));
  return new NextRequest('http://localhost:3000/dashboard', {
    headers: value ? { cookie: `sb-project-auth-token=${value}` } : {},
  });
}

const future = () => Math.floor(Date.now() / 1000) + 600;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.denied = false;
  mocks.readNativeSessionUser.mockResolvedValue(null);
  mocks.env = {
    WRITE_AUTHORITY: 'cloudflare',
    WORKER_SELF_REFERENCE: { fetch: mocks.selfFetch },
    APP_DB: {
      prepare: () => ({
        bind: () => ({ all: async () => ({ results: mocks.denied ? [{}] : [] }) }),
      }),
    },
  };
});

describe('handlePageAuth after cutover', () => {
  it('accepts a legacy cookie whose access token verifies locally', async () => {
    const { user } = await handlePageAuth(await pageRequest(future()));
    expect(user).toEqual({ id: SUB, email: 'legacy@example.test' });
    expect(mocks.updateSession).not.toHaveBeenCalled();
    expect(mocks.selfFetch).not.toHaveBeenCalled();
  });

  it('refuses a verified token for a blocked or revoked account', async () => {
    mocks.denied = true;
    expect((await handlePageAuth(await pageRequest(future()))).user).toBeNull();
  });

  it('spends the refresh token once, sets the native cookie and expires the legacy cookie', async () => {
    const issued = new Headers();
    issued.append('set-cookie', 'better-auth.session_token=signed; Path=/; HttpOnly');
    issued.append('set-cookie', 'miu_native_session=1; Path=/');
    mocks.selfFetch.mockResolvedValue(new Response(null, { status: 204, headers: issued }));
    // Only the request that carries the freshly issued cookie reaches the session lookup.
    mocks.readNativeSessionUser.mockResolvedValue({ id: SUB, email: 'legacy@example.test' });

    const { user, response } = await handlePageAuth(await pageRequest(1));

    expect(user).toEqual({ id: SUB, email: 'legacy@example.test' });
    const [request] = mocks.selfFetch.mock.calls[0] as [Request];
    expect(new URL(request.url).pathname).toBe('/api/auth/legacy-exchange');
    expect(await request.json()).toEqual({ refreshToken: 'refresh-12chars' });
    const cookies = response.headers.getSetCookie().join('\n');
    expect(cookies).toContain('better-auth.session_token=signed');
    expect(cookies).toMatch(/sb-project-auth-token=;/);
  });

  it('stays signed out when the exchange is refused', async () => {
    mocks.selfFetch.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await handlePageAuth(await pageRequest(1))).user).toBeNull();
  });

  it('stays signed out without any session cookie', async () => {
    expect((await handlePageAuth(await pageRequest(null))).user).toBeNull();
  });

  it('uses Supabase Auth unchanged while the writer is still Supabase', async () => {
    mocks.env = { WRITE_AUTHORITY: 'supabase', APP_DB: {} };
    mocks.updateSession.mockResolvedValue({
      user: { id: 'live', email: 'live@example.test' },
      supabaseResponse: NextResponse.next(),
    });
    const { user } = await handlePageAuth(await pageRequest(future()));
    expect(user).toEqual({ id: 'live', email: 'live@example.test' });
    expect(mocks.updateSession).toHaveBeenCalledTimes(1);
  });
});
