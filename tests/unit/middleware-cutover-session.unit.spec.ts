import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  updateSession: vi.fn(),
  selfFetch: vi.fn(),
  d1Reads: vi.fn(),
  env: {} as Record<string, unknown>,
}));

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn() }));
vi.mock('@supabase/ssr', () => ({ createServerClient: vi.fn() }));
vi.mock('@server/rateLimit', () => ({
  rateLimit: { limit: vi.fn() },
  publicRateLimit: { limit: vi.fn() },
}));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: mocks.env }),
}));
vi.mock('@server/cloudflare/native-session', () => ({
  nativeSessionCookieName: () => 'better-auth.session_token',
  // The session lookup answers only for a request that carries the native cookie.
  readNativeSessionUser: vi.fn(async (_db: unknown, headers: Headers) =>
    headers.get('cookie')?.includes('better-auth.session_token=')
      ? { id: SUB, email: 'legacy@example.test' }
      : null
  ),
  usesNativePasswordAuthority: vi.fn().mockResolvedValue(false),
}));
vi.mock('@shared/utils/supabase/middleware', () => ({ updateSession: mocks.updateSession }));
vi.mock('@shared/config/env', () => ({
  clientEnv: { SUPABASE_URL: 'https://test.supabase.co', SUPABASE_ANON_KEY: 'anon' },
  serverEnv: {
    ENV: 'production',
    NODE_ENV: 'production',
    BASE_URL: 'http://localhost:3000',
    BETTER_AUTH_SECRET: 'x'.repeat(32),
    SUPABASE_JWT_SECRET: 'a-synthetic-jwt-secret-for-tests-only',
    AMPLITUDE_API_KEY: 'test_amplitude_api_key',
  },
  isDevelopment: () => false,
}));

const SUB = '11111111-1111-4111-8111-111111111111';
const SESSION = '22222222-2222-4222-8222-222222222222';
const SECRET = 'a-synthetic-jwt-secret-for-tests-only';
const b64 = (value: string | Uint8Array) => Buffer.from(value).toString('base64url');

async function expiredJwt() {
  const input = `${b64(JSON.stringify({ alg: 'HS256' }))}.${b64(
    JSON.stringify({
      sub: SUB,
      session_id: SESSION,
      email: 'legacy@example.test',
      aud: 'authenticated',
      exp: 1,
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

async function request(path: string, cookies: Record<string, string> = {}) {
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  return new NextRequest(`http://localhost:3000${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

const legacyCookie = async () => ({
  'sb-project-auth-token':
    'base64-' +
    b64(JSON.stringify({ access_token: await expiredJwt(), refresh_token: 'refresh-12chars' })),
});

function cutover() {
  mocks.env = {
    WRITE_AUTHORITY: 'cloudflare',
    WORKER_SELF_REFERENCE: { fetch: mocks.selfFetch },
    APP_DB: {
      prepare: () => ({
        bind: () => ({
          all: async () => {
            mocks.d1Reads();
            return { results: [] };
          },
        }),
      }),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env = {};
  mocks.updateSession.mockResolvedValue({ user: null, supabaseResponse: NextResponse.next() });
  const issued = new Headers();
  issued.append('set-cookie', 'better-auth.session_token=signed; Path=/; HttpOnly');
  mocks.selfFetch.mockImplementation(
    async () => new Response(null, { status: 204, headers: issued })
  );
});

describe('middleware after cutover', () => {
  it.each(['/dashboard', '/dashboard/billing', '/pricing', '/blog/some-post', '/tools/upscale'])(
    'exchanges an expired legacy session on GET %s',
    async path => {
      cutover();
      const { middleware } = await import('../../middleware');
      const response = await middleware(await request(path, await legacyCookie()));
      const cookies = response.headers.getSetCookie().join('\n');
      expect(mocks.selfFetch).toHaveBeenCalledTimes(1);
      expect(cookies).toContain('better-auth.session_token=signed');
      expect(cookies).toMatch(/sb-project-auth-token=; Path=\/; Max-Age=0/);
    }
  );

  it('carries the minted cookie on the /?login=1 rewrite and spends the token once', async () => {
    cutover();
    const { middleware } = await import('../../middleware');
    const response = await middleware(await request('/?login=1', await legacyCookie()));
    expect(mocks.selfFetch).toHaveBeenCalledTimes(1);
    expect(response.headers.getSetCookie().join('\n')).toContain(
      'better-auth.session_token=signed'
    );
  });

  it('carries the minted cookie on the root redirect to the dashboard', async () => {
    cutover();
    const { middleware } = await import('../../middleware');
    const response = await middleware(await request('/', await legacyCookie()));
    expect(response.headers.get('location')).toContain('/dashboard');
    expect(mocks.selfFetch).toHaveBeenCalledTimes(1);
    expect(response.headers.getSetCookie().join('\n')).toContain(
      'better-auth.session_token=signed'
    );
  });

  it('leaves an anonymous page request untouched', async () => {
    cutover();
    const { middleware } = await import('../../middleware');
    const response = await middleware(await request('/pricing'));
    expect(mocks.selfFetch).not.toHaveBeenCalled();
    expect(mocks.d1Reads).not.toHaveBeenCalled();
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('leaves a request that already has a native cookie untouched', async () => {
    cutover();
    const { middleware } = await import('../../middleware');
    const response = await middleware(
      await request('/pricing', { ...(await legacyCookie()), 'better-auth.session_token': 'x' })
    );
    expect(mocks.selfFetch).not.toHaveBeenCalled();
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('does not exchange on API or asset requests', async () => {
    cutover();
    const { publicRateLimit } = await import('@server/rateLimit');
    vi.mocked(publicRateLimit.limit).mockResolvedValue({
      success: true,
      limit: 10,
      remaining: 9,
      reset: 0,
    } as never);
    const { middleware } = await import('../../middleware');
    await middleware(await request('/api/health', await legacyCookie()));
    await middleware(await request('/images/logo.png', await legacyCookie()));
    expect(mocks.selfFetch).not.toHaveBeenCalled();
  });
});

describe('middleware before cutover', () => {
  it('does not exchange while Supabase is the writer', async () => {
    mocks.env = { WRITE_AUTHORITY: 'supabase', APP_DB: {} };
    const { middleware } = await import('../../middleware');
    const response = await middleware(await request('/pricing', await legacyCookie()));
    expect(mocks.selfFetch).not.toHaveBeenCalled();
    expect(mocks.updateSession).not.toHaveBeenCalled();
    expect(response.headers.getSetCookie()).toEqual([]);
  });
});
