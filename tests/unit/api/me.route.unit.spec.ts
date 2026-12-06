import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@app/api/me/route';
import { middleware } from '../../../middleware';

const { cloudflareContext } = vi.hoisted(() => ({
  cloudflareContext: vi.fn(),
}));

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: cloudflareContext }));
vi.mock('@shared/config/env', () => ({
  clientEnv: {},
  serverEnv: { ENV: 'test', NODE_ENV: 'test', PLAYWRIGHT_TEST: '0' },
  isDevelopment: () => false,
}));

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';

describe('GET /api/me', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('does not read the database without middleware authentication context', async () => {
    const response = await GET(new NextRequest('http://localhost/api/me'));

    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(cloudflareContext).not.toHaveBeenCalled();
  });

  it('rejects a forged identity on an unauthenticated request through middleware', async () => {
    const response = await middleware(
      new NextRequest('http://localhost/api/me', { headers: { 'X-User-Id': OTHER_USER_ID } })
    );

    expect(response.status).toBe(401);
  });

  it('reads only the verified caller from the bound Cloudflare account database', async () => {
    const profile = {
      id: USER_ID,
      subscription_credits_balance: 13,
      purchased_credits_balance: 22,
    };
    const subscription = { id: 'sub_preview', user_id: USER_ID, cancel_at_period_end: 0 };
    const bind = vi.fn().mockReturnThis();
    const prepare = vi.fn().mockReturnValue({ bind });
    const batch = vi.fn().mockResolvedValue([{ results: [profile] }, { results: [subscription] }]);
    cloudflareContext.mockReturnValue({
      env: { APP_DB: { prepare, batch } },
    });

    const response = await GET(
      new NextRequest(`http://localhost/api/me?userId=${OTHER_USER_ID}`, {
        headers: { 'X-User-Id': USER_ID },
      })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      userId: USER_ID,
      profile,
      subscription: { ...subscription, cancel_at_period_end: false },
    });
    expect(bind.mock.calls).toEqual([[USER_ID], [USER_ID]]);
  });

  it.each([true, false])('reports native password capability as %s', async capability => {
    const bind = vi.fn().mockReturnThis();
    const prepare = vi.fn().mockReturnValue({ bind });
    const batch = vi
      .fn()
      .mockResolvedValue([
        { results: [] },
        { results: [] },
        { results: [{ has_password: Number(capability) }] },
      ]);
    cloudflareContext.mockReturnValue({
      env: { APP_DB: { prepare, batch } },
    });
    const response = await GET(
      new NextRequest('http://localhost/api/me', {
        headers: { 'X-User-Id': USER_ID, 'X-User-Email': 'native@example.test' },
      })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      userId: USER_ID,
      email: 'native@example.test',
      canChangePassword: capability,
      profile: null,
      subscription: null,
    });
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining("providerId = 'credential'"));
    expect(bind).toHaveBeenLastCalledWith(USER_ID, USER_ID);
  });

  it('fails closed when a Cloudflare profile exists without imported credit balances', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    const prepare = vi.fn().mockReturnValue({ bind: vi.fn().mockReturnThis() });
    const batch = vi.fn().mockResolvedValue([
      {
        results: [
          { id: USER_ID, subscription_credits_balance: null, purchased_credits_balance: null },
        ],
      },
      { results: [] },
    ]);
    cloudflareContext.mockReturnValue({
      env: { APP_DB: { prepare, batch } },
    });
    const response = await GET(
      new NextRequest('http://localhost/api/me', { headers: { 'X-User-Id': USER_ID } })
    );
    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('returns a generic, uncached 500 on a database error', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    const prepare = vi.fn().mockReturnValue({ bind: vi.fn().mockReturnThis() });
    const batch = vi.fn().mockRejectedValue(new Error('internal database details'));
    cloudflareContext.mockReturnValue({ env: { APP_DB: { prepare, batch } } });

    const response = await GET(
      new NextRequest('http://localhost/api/me', { headers: { 'X-User-Id': USER_ID } })
    );

    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ error: 'Failed to load account' });
  });
});
