import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  verifyApiAuth: vi.fn(),
  deleteD1Account: vi.fn(),
  database: vi.fn(),
  track: vi.fn(),
}));

vi.mock('@/lib/middleware/auth', () => ({ verifyApiAuth: mocks.verifyApiAuth }));
vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: mocks.database,
}));
vi.mock('@server/cloudflare/account-deletion', () => ({ deleteD1Account: mocks.deleteD1Account }));
vi.mock('@server/analytics', () => ({ trackServerEvent: mocks.track }));
vi.mock('@shared/config/env', () => ({ serverEnv: { AMPLITUDE_API_KEY: 'test-key' } }));

import { POST } from '../../../app/api/account/delete/route';

function makeRequest() {
  return new NextRequest('http://localhost/api/account/delete', { method: 'POST' });
}

describe('POST /api/account/delete', () => {
  const database = { prepare: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.database.mockReturnValue(database);
    mocks.verifyApiAuth.mockResolvedValue({ user: { id: 'user-1' } });
    mocks.deleteD1Account.mockResolvedValue({ credits_forfeited: 3 });
    mocks.track.mockResolvedValue(undefined);
  });

  test('returns the authentication error when the caller is not authenticated', async () => {
    mocks.verifyApiAuth.mockResolvedValue({
      error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    });
    const res = await POST(makeRequest());
    expect(res.status).toBe(401);
    expect(mocks.deleteD1Account).not.toHaveBeenCalled();
  });

  test('deletes the verified caller account through D1 and tracks the event', async () => {
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true });
    expect(mocks.deleteD1Account).toHaveBeenCalledWith(database, 'user-1');
    expect(mocks.track).toHaveBeenCalledWith(
      'account_delete_completed',
      { method: 'self_serve', credits_forfeited: 3 },
      { apiKey: 'test-key', userId: 'user-1' }
    );
  });

  test('keeps the deletion successful when analytics fails', async () => {
    mocks.track.mockRejectedValue(new Error('analytics down'));
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
  });

  test('returns 409 when the account is unavailable', async () => {
    mocks.deleteD1Account.mockResolvedValue(null);
    const res = await POST(makeRequest());
    expect(res.status).toBe(409);
    expect(mocks.track).not.toHaveBeenCalled();
  });

  test('returns 500 when the D1 deletion throws', async () => {
    mocks.deleteD1Account.mockRejectedValue(new Error('d1 unavailable'));
    const res = await POST(makeRequest());
    expect(res.status).toBe(500);
  });
});
