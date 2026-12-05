import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminFetch } from '@client/utils/admin-api-client';

const userUrl = '/api/admin/users/22222222-2222-4222-8222-222222222222';
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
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

  it('turns an error response into a thrown message', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: 'Forbidden' }, { status: 403 }));
    await expect(adminFetch('/api/admin/stats')).rejects.toThrow('Forbidden');
  });
});
