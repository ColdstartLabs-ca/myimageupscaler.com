import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readNativeSessionUser: vi.fn(),
  env: {} as Record<string, unknown>,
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
  },
}));

import { handlePageAuth } from '@lib/middleware/auth';

const NATIVE_USER = { id: '11111111-1111-4111-8111-111111111111', email: 'native@example.test' };

const pageRequest = (cookie?: string) =>
  new NextRequest('http://localhost:3000/dashboard', { headers: cookie ? { cookie } : {} });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readNativeSessionUser.mockResolvedValue(NATIVE_USER);
  mocks.env = { APP_DB: {} };
});

describe('handlePageAuth', () => {
  it('accepts a valid native session cookie', async () => {
    const { user } = await handlePageAuth(pageRequest('better-auth.session_token=signed'));
    expect(user).toEqual(NATIVE_USER);
  });

  it('stays signed out when the native session is not valid', async () => {
    mocks.readNativeSessionUser.mockResolvedValue(null);
    const { user } = await handlePageAuth(pageRequest('better-auth.session_token=signed'));
    expect(user).toBeNull();
  });

  it('stays signed out when the session lookup fails', async () => {
    mocks.readNativeSessionUser.mockRejectedValue(new Error('D1 unavailable'));
    const { user } = await handlePageAuth(pageRequest('better-auth.session_token=signed'));
    expect(user).toBeNull();
  });

  it('does not accept a pre-cutover Supabase cookie', async () => {
    const { user } = await handlePageAuth(pageRequest('sb-project-auth-token=base64-eyJ9'));
    expect(user).toBeNull();
    expect(mocks.readNativeSessionUser).not.toHaveBeenCalled();
  });
});
