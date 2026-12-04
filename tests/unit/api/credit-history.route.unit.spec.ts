import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  batch: vi.fn(),
  prepare: vi.fn(),
  legacyFrom: vi.fn(),
}));

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: mocks.context }));
vi.mock('@server/supabase/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.legacyFrom },
}));

import { GET } from '../../../app/api/credits/history/route';

const request = (query = '', userId?: string) =>
  new NextRequest('https://preview.example.test/api/credits/history' + query, {
    headers: userId ? { 'X-User-Id': userId } : {},
  });

describe('credit history', () => {
  beforeEach(() => {
    mocks.context.mockReturnValue({
      env: { ACCOUNT_READS_ON_D1: '1', APP_DB: { batch: mocks.batch, prepare: mocks.prepare } },
    });
    mocks.prepare.mockImplementation((sql: string) => ({
      bind: (...values: unknown[]) => ({ sql, values }),
    }));
  });

  it('refuses a request without verified account context before touching the ledger', async () => {
    expect((await GET(request())).status).toBe(401);
    expect(mocks.context).not.toHaveBeenCalled();
    expect(mocks.legacyFrom).not.toHaveBeenCalled();
  });

  it('paginates and counts only the verified owner with stable ordering', async () => {
    const transaction = {
      id: 'debit',
      user_id: 'owner',
      type: 'usage',
      amount: -1,
      reference_id: null,
      description: null,
      created_at: '2026-12-04T00:00:00Z',
    };
    mocks.batch.mockResolvedValue([{ results: [transaction] }, { results: [{ total: 101 }] }]);
    const response = await GET(request('?limit=999999999&offset=1', 'owner'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect((await response.json()).data).toEqual({
      transactions: [transaction],
      pagination: { limit: 100, offset: 1, total: 101 },
    });
    expect(mocks.batch).toHaveBeenCalledWith([
      {
        sql: expect.stringMatching(/WHERE user_id = \?.*ORDER BY unixepoch.*id LIMIT/s),
        values: ['owner', 100, 1],
      },
      { sql: expect.stringMatching(/WHERE user_id = \?/), values: ['owner'] },
    ]);
    expect(mocks.legacyFrom).not.toHaveBeenCalled();
  });

  it('uses a safe default for malformed pagination and never falls through on a D1 failure', async () => {
    mocks.batch.mockRejectedValue(new Error('D1 is unavailable'));
    const response = await GET(request('?limit=abc&offset=-10', 'owner'));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to fetch credit history' });
    expect(mocks.batch.mock.calls[0][0][0].values).toEqual(['owner', 50, 0]);
    expect(mocks.legacyFrom).not.toHaveBeenCalled();
  });
});
