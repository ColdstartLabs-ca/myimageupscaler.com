import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@app/api/me/route';
import { middleware } from '../../../middleware';

const { from, getUser, cloudflareContext } = vi.hoisted(() => ({
  from: vi.fn(),
  getUser: vi.fn(),
  cloudflareContext: vi.fn(),
}));

vi.mock('@server/supabase/supabaseAdmin', () => ({ supabaseAdmin: { from } }));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: cloudflareContext }));
vi.mock('@supabase/ssr', () => ({ createServerClient: () => ({ auth: { getUser } }) }));
vi.mock('@shared/config/env', () => ({
  clientEnv: {
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
  },
  serverEnv: {
    ENV: 'test',
    NODE_ENV: 'test',
    PLAYWRIGHT_TEST: '0',
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
  },
  isDevelopment: () => false,
}));

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';

function query(data: unknown, error: { code?: string; message: string } | null = null) {
  const builder = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }),
  };
  return builder;
}

describe('GET /api/me', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('does not read the database without middleware authentication context', async () => {
    const response = await GET(new NextRequest('http://localhost/api/me'));

    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(from).not.toHaveBeenCalled();
  });

  it('rejects a forged identity on an unauthenticated request through middleware', async () => {
    const response = await middleware(
      new NextRequest('http://localhost/api/me', { headers: { 'X-User-Id': OTHER_USER_ID } })
    );

    expect(response.status).toBe(401);
    expect(from).not.toHaveBeenCalled();
  });

  it('uses only the verified caller and reads the latest active or trialing subscription', async () => {
    const profile = { id: USER_ID, role: 'admin', subscription_credits_balance: 7 };
    const subscription = { id: 'sub_123', user_id: USER_ID, status: 'trialing' };
    const profiles = query(profile);
    const subscriptions = query(subscription);
    from.mockReturnValueOnce(profiles).mockReturnValueOnce(subscriptions);
    getUser.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });

    const url = `http://localhost/api/me?userId=${OTHER_USER_ID}`;
    const auth = await middleware(
      new NextRequest(url, {
        headers: { Authorization: 'Bearer e30.e30.c2ln', 'X-User-Id': OTHER_USER_ID },
      })
    );
    expect(auth.status).toBe(200);
    expect(auth.headers.get('x-middleware-request-x-user-id')).toBe(USER_ID);

    const response = await GET(
      new NextRequest(url, {
        headers: { 'X-User-Id': auth.headers.get('x-middleware-request-x-user-id')! },
      })
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ userId: USER_ID, profile, subscription });
    expect(from.mock.calls.flat()).toEqual(['profiles', 'subscriptions']);
    expect(profiles.eq).toHaveBeenCalledWith('id', USER_ID);
    expect(subscriptions.eq).toHaveBeenCalledWith('user_id', USER_ID);
    expect(subscriptions.in).toHaveBeenCalledWith('status', ['active', 'trialing']);
    expect(subscriptions.order).toHaveBeenCalledWith('created_at', { ascending: false });
    expect(subscriptions.limit).toHaveBeenCalledWith(1);
    expect(
      profiles.select.mock.calls[0][0].split(',').map((field: string) => field.trim())
    ).toEqual(
      expect.arrayContaining(['role', 'subscription_credits_balance', 'purchased_credits_balance'])
    );
    expect(subscriptions.select.mock.calls[0][0]).toContain('scheduled_change_date');
    expect(profiles.select).not.toHaveBeenCalledWith('*');
    expect(subscriptions.select).not.toHaveBeenCalledWith('*');
  });

  it('returns nullable profile and subscription for a caller with no rows', async () => {
    from.mockReturnValueOnce(query(null)).mockReturnValueOnce(query(null));

    const response = await GET(
      new NextRequest('http://localhost/api/me', { headers: { 'X-User-Id': USER_ID } })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId: USER_ID, profile: null, subscription: null });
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
      env: { ACCOUNT_READS_ON_D1: '1', APP_DB: { prepare, batch } },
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
    expect(from).not.toHaveBeenCalled();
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
      env: { ACCOUNT_READS_ON_D1: '1', APP_DB: { prepare, batch } },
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
      env: { ACCOUNT_READS_ON_D1: '1', APP_DB: { prepare, batch } },
    });
    const response = await GET(
      new NextRequest('http://localhost/api/me', { headers: { 'X-User-Id': USER_ID } })
    );
    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(from).not.toHaveBeenCalled();
  });

  it('preserves the subscription read on schemas without scheduled change columns', async () => {
    const subscription = { id: 'sub_123', user_id: USER_ID, status: 'active' };
    const olderSchema = query(subscription);
    from
      .mockReturnValueOnce(query(null))
      .mockReturnValueOnce(
        query(null, {
          code: '42703',
          message: 'column subscriptions.scheduled_price_id does not exist',
        })
      )
      .mockReturnValueOnce(olderSchema);

    const response = await GET(
      new NextRequest('http://localhost/api/me', { headers: { 'X-User-Id': USER_ID } })
    );

    expect(await response.json()).toEqual({ userId: USER_ID, profile: null, subscription });
    expect(response.status).toBe(200);
    expect(olderSchema.select.mock.calls[0][0]).not.toContain('scheduled_price_id');
    expect(olderSchema.eq).toHaveBeenCalledWith('user_id', USER_ID);
  });

  it('returns a generic, uncached 500 on a database error', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    from
      .mockReturnValueOnce(query(null, { message: 'internal database details' }))
      .mockReturnValueOnce(query(null));

    const response = await GET(
      new NextRequest('http://localhost/api/me', { headers: { 'X-User-Id': USER_ID } })
    );

    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ error: 'Failed to load account' });
  });
});
