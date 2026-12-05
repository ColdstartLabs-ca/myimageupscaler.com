import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readNativeSessionUser: vi.fn(),
  env: { APP_DB: {} } as Record<string, unknown>,
}));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: mocks.env }),
}));
vi.mock('@server/cloudflare/native-session', () => ({
  nativeSessionCookieName: () => 'better-auth.session_token',
  readNativeSessionUser: mocks.readNativeSessionUser,
}));
vi.mock('@shared/config/env', () => ({
  serverEnv: {
    BASE_URL: 'http://localhost:3000',
    BETTER_AUTH_SECRET: 'x'.repeat(32),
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
});

describe('verifyApiAuth with a native session cookie', () => {
  it('authenticates a valid native cookie even when a stale bearer header is present', async () => {
    const result = await verifyApiAuth(
      request('GET', '/api/me', { authorization: `Bearer ${JWT}` })
    );
    expect(result).toEqual({ user: NATIVE_USER });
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

  it('rejects a legacy bearer when the native cookie is not valid', async () => {
    mocks.readNativeSessionUser.mockResolvedValue(null);
    const result = await verifyApiAuth(
      request('GET', '/api/me', { authorization: `Bearer ${JWT}` })
    );
    expect('error' in result && result.error.status).toBe(401);
  });

  it('rejects a legacy bearer when the native session lookup fails', async () => {
    mocks.readNativeSessionUser.mockRejectedValue(new Error('D1 unavailable'));
    const result = await verifyApiAuth(
      request('GET', '/api/me', { authorization: `Bearer ${JWT}` })
    );
    expect('error' in result && result.error.status).toBe(401);
  });

  it('reports 503 when the native session lookup fails and no bearer exists', async () => {
    mocks.readNativeSessionUser.mockRejectedValue(new Error('D1 unavailable'));
    const result = await verifyApiAuth(request('GET', '/api/me'));
    expect('error' in result && result.error.status).toBe(503);
  });

  it('rejects a request without a cookie or a bearer', async () => {
    const result = await verifyApiAuth(
      new NextRequest('http://localhost:3000/api/me', { method: 'GET' })
    );
    expect('error' in result && result.error.status).toBe(401);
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
