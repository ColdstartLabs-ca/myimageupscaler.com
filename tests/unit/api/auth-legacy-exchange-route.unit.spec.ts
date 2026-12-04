import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  exchange: vi.fn(),
  env: {} as Record<string, unknown>,
}));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: mocks.env, ctx: { waitUntil: vi.fn() } }),
}));
vi.mock('@server/cloudflare/native-auth', () => ({
  createNativeAuth: () => ({ api: { exchangeLegacyRefresh: mocks.exchange } }),
}));
vi.mock('@server/cloudflare/account-database', () => ({ configuredApplicationDatabase: vi.fn() }));
vi.mock('@server/cloudflare/credit-authority-binding', () => ({
  configuredCreditAuthority: vi.fn(),
}));
vi.mock('@server/services/email.service', () => ({ getEmailService: vi.fn() }));
vi.mock('@shared/config/env', () => ({
  serverEnv: { BASE_URL: 'https://app.example.test', BETTER_AUTH_SECRET: 'x'.repeat(32) },
  clientEnv: {},
}));

import { POST } from '@/app/api/auth/[...path]/route';

const post = (body: unknown, origin = 'https://app.example.test') =>
  POST(
    new Request('https://app.example.test/api/auth/legacy-exchange', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env = { APP_DB: {}, WRITE_AUTHORITY: 'cloudflare' };
  const headers = new Headers();
  headers.append('set-cookie', '__Secure-better-auth.session_token=signed; HttpOnly');
  mocks.exchange.mockResolvedValue(new Response(null, { status: 204, headers }));
});

describe('POST /api/auth/legacy-exchange', () => {
  it('does not exist while Supabase is the writer', async () => {
    mocks.env = { APP_DB: {}, WRITE_AUTHORITY: 'supabase' };
    expect((await post({ refreshToken: 'abcdef123456' })).status).toBe(404);
    expect(mocks.exchange).not.toHaveBeenCalled();
  });

  it('rejects a foreign origin before reading the token', async () => {
    expect((await post({ refreshToken: 'abcdef123456' }, 'https://evil.example.test')).status).toBe(
      403
    );
    expect(mocks.exchange).not.toHaveBeenCalled();
  });

  it.each([{}, { refreshToken: '' }, { refreshToken: 'x'.repeat(513) }, { refreshToken: 7 }])(
    'rejects a malformed body %j',
    async body => {
      expect((await post(body)).status).toBe(400);
      expect(mocks.exchange).not.toHaveBeenCalled();
    }
  );

  it('returns the session cookie and a readable marker, and never echoes the token', async () => {
    const response = await post({ refreshToken: 'abcdef123456' });
    expect(response.status).toBe(204);
    expect(mocks.exchange).toHaveBeenCalledWith(
      expect.objectContaining({ body: { refreshToken: 'abcdef123456' } })
    );
    const cookies = response.headers.getSetCookie().join('\n');
    expect(cookies).toContain('better-auth.session_token=signed');
    expect(cookies).toMatch(/miu_native_session=1;.*Secure/);
    expect(cookies + (await response.text())).not.toContain('abcdef123456');
  });

  it('passes a refusal through without a marker cookie', async () => {
    mocks.exchange.mockResolvedValue(Response.json({ message: 'no' }, { status: 401 }));
    const response = await post({ refreshToken: 'abcdef123456' });
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
  });
});
