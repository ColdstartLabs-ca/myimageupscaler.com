import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientEnv } from '@shared/config/env';

vi.mock('@shared/utils/supabase/client', () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}));

import { adminFetch } from '@client/utils/admin-api-client';

const userUrl = '/api/admin/users/22222222-2222-4222-8222-222222222222';
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
  clientEnv.ENABLE_NATIVE_SESSION_BRIDGE = 'true';
});

afterEach(() => {
  clientEnv.ENABLE_NATIVE_SESSION_BRIDGE = 'false';
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe('adminFetch with a native session cookie only', () => {
  it.each([
    ['POST', '/api/admin/subscription'],
    ['PATCH', userUrl],
    ['DELETE', userUrl],
    ['POST', '/api/admin/credits/adjust'],
  ])('sends %s %s without a bearer header', async (method, url) => {
    await expect(adminFetch(url, { method, body: '{}' })).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty('Authorization');
  });

  it('still requires a login for routes the server does not serve from the cookie', async () => {
    await expect(adminFetch('/api/admin/other', { method: 'POST' })).rejects.toThrow(
      'Authentication required'
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
