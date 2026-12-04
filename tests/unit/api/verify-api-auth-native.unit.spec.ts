import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readNativeSessionUser: vi.fn(),
  getUser: vi.fn(),
  env: { APP_DB: {} } as Record<string, unknown>,
}));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: mocks.env }),
}));
vi.mock('@server/cloudflare/native-session', () => ({
  nativeSessionCookieName: () => 'better-auth.session_token',
  readNativeSessionUser: mocks.readNativeSessionUser,
  usesNativePasswordAuthority: vi.fn().mockResolvedValue(false),
}));
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser } }),
}));
vi.mock('@shared/utils/supabase/middleware', () => ({ updateSession: vi.fn() }));
vi.mock('@shared/config/env', () => ({
  serverEnv: {
    BASE_URL: 'http://localhost:3000',
    BETTER_AUTH_SECRET: 'x'.repeat(32),
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon',
    SUPABASE_JWT_SECRET: 'a-synthetic-jwt-secret-for-tests-only',
    ENV: 'production',
    NODE_ENV: 'production',
  },
}));

import { verifyApiAuth } from '@lib/middleware/auth';

const JWT = 'aaa.bbb.ccc';
const NATIVE_USER = { id: '11111111-1111-4111-8111-111111111111', email: 'native@example.test' };

function request(method: string, path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: { cookie: 'better-auth.session_token=signed', ...headers },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env = { APP_DB: {} };
  mocks.readNativeSessionUser.mockResolvedValue(NATIVE_USER);
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: new Error('retired') });
});

describe('verifyApiAuth with a native session cookie', () => {
  it('prefers a valid native cookie over a legacy bearer header', async () => {
    const result = await verifyApiAuth(
      request('GET', '/api/me', { authorization: `Bearer ${JWT}` })
    );
    expect(result).toEqual({ user: NATIVE_USER });
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it('keeps the strict origin check on mutations that carry a bearer header', async () => {
    const result = await verifyApiAuth(
      request('POST', '/api/checkout', {
        authorization: `Bearer ${JWT}`,
        origin: 'https://evil.test',
      })
    );
    expect('error' in result && result.error.status).toBe(403);
  });

  it('falls back to the legacy bearer when the native cookie is not valid', async () => {
    mocks.readNativeSessionUser.mockResolvedValue(null);
    mocks.getUser.mockResolvedValue({
      data: { user: { id: 'legacy', email: 'l@x.test' } },
      error: null,
    });
    const result = await verifyApiAuth(
      request('GET', '/api/me', { authorization: `Bearer ${JWT}` })
    );
    expect(result).toEqual({ user: { id: 'legacy', email: 'l@x.test' } });
  });

  it('keeps Supabase sign-in working when the native session lookup fails', async () => {
    mocks.readNativeSessionUser.mockRejectedValue(new Error('D1 unavailable'));
    mocks.getUser.mockResolvedValue({
      data: { user: { id: 'legacy', email: 'l@x.test' } },
      error: null,
    });
    const result = await verifyApiAuth(
      request('GET', '/api/me', { authorization: `Bearer ${JWT}` })
    );
    expect(result).toEqual({ user: { id: 'legacy', email: 'l@x.test' } });
  });

  it('reports 503 when the native session lookup fails and no bearer exists', async () => {
    mocks.readNativeSessionUser.mockRejectedValue(new Error('D1 unavailable'));
    const result = await verifyApiAuth(request('GET', '/api/me'));
    expect('error' in result && result.error.status).toBe(503);
  });

  it.each([
    ['POST', '/api/admin/subscription'],
    ['PATCH', '/api/admin/users/22222222-2222-4222-8222-222222222222'],
    ['DELETE', '/api/admin/users/22222222-2222-4222-8222-222222222222'],
  ])('authenticates %s %s from the native cookie alone', async (method, path) => {
    const result = await verifyApiAuth(request(method, path, { origin: 'http://localhost:3000' }));
    expect(result).toEqual({ user: NATIVE_USER });
  });
});

describe('verifyApiAuth after cutover (WRITE_AUTHORITY=cloudflare)', () => {
  const SECRET = 'a-synthetic-jwt-secret-for-tests-only';
  const SUB = '11111111-1111-4111-8111-111111111111';
  const SESSION = '22222222-2222-4222-8222-222222222222';
  const b64 = (value: string | Uint8Array) => Buffer.from(value).toString('base64url');

  async function jwt(patch: Record<string, unknown> = {}, secret = SECRET) {
    const input = `${b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64(
      JSON.stringify({
        sub: SUB,
        session_id: SESSION,
        email: 'legacy@example.test',
        aud: 'authenticated',
        exp: Math.floor(Date.now() / 1000) + 600,
        ...patch,
      })
    )}`;
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(input));
    return `${input}.${b64(new Uint8Array(signature))}`;
  }

  const bearer = async (patch?: Record<string, unknown>, secret?: string) =>
    new NextRequest('http://localhost:3000/api/me', {
      headers: { authorization: `Bearer ${await jwt(patch, secret)}` },
    });

  function cutover(denied: boolean | Error = false) {
    mocks.env = {
      WRITE_AUTHORITY: 'cloudflare',
      APP_DB: {
        prepare: () => ({
          bind: () => ({
            all: async () => {
              if (denied instanceof Error) throw denied;
              return { results: denied ? [{}] : [] };
            },
          }),
        }),
      },
    };
  }

  it('verifies a valid legacy token locally and never calls Supabase Auth', async () => {
    cutover();
    const result = await verifyApiAuth(await bearer());
    expect(result).toEqual({ user: { id: SUB, email: 'legacy@example.test' } });
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it.each([
    ['expired', { exp: Math.floor(Date.now() / 1000) - 5 }, SECRET],
    ['signed with another secret', {}, 'another-secret'],
  ])('rejects a %s token without calling Supabase Auth', async (_label, patch, secret) => {
    cutover();
    const result = await verifyApiAuth(await bearer(patch, secret));
    expect('error' in result && result.error.status).toBe(401);
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it('rejects a blocked, revoked or native-password account', async () => {
    cutover(true);
    const result = await verifyApiAuth(await bearer());
    expect('error' in result && result.error.status).toBe(401);
  });

  it('reports 503 when the revocation state cannot be read', async () => {
    cutover(new Error('D1 unavailable'));
    const result = await verifyApiAuth(await bearer());
    expect('error' in result && result.error.status).toBe(503);
  });

  it('still prefers a valid native cookie', async () => {
    cutover();
    const request = new NextRequest('http://localhost:3000/api/me', {
      headers: { cookie: 'better-auth.session_token=signed', authorization: 'Bearer aaa.bbb.ccc' },
    });
    expect(await verifyApiAuth(request)).toEqual({ user: NATIVE_USER });
  });

  it('leaves Supabase sign-in unchanged while the writer is still Supabase', async () => {
    mocks.env = { WRITE_AUTHORITY: 'supabase', APP_DB: {} };
    mocks.getUser.mockResolvedValue({
      data: { user: { id: 'live', email: 'live@example.test' } },
      error: null,
    });
    const result = await verifyApiAuth(await bearer({ exp: 1 }));
    expect(result).toEqual({ user: { id: 'live', email: 'live@example.test' } });
    expect(mocks.getUser).toHaveBeenCalledTimes(1);
  });
});
