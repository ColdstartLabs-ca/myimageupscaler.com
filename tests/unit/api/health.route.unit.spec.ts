import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  d1: vi.fn(),
  creditHealth: vi.fn(),
  getCronJobHealth: vi.fn(),
  supabase: vi.fn(),
}));

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: mocks.context }));
vi.mock('@server/supabase/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.supabase },
}));
vi.mock('@server/services/cronHealth.service', () => ({
  getCronJobHealth: mocks.getCronJobHealth,
}));

import { GET } from '../../../app/api/health/route';

describe('application health', () => {
  beforeEach(() => {
    mocks.context.mockReturnValue({
      env: {
        APP_HEALTH_ON_D1: '1',
        APP_DB: { prepare: (sql: string) => sql, batch: mocks.d1 },
        CREDIT_AUTHORITY_NAME: 'test',
        CREDIT_AUTHORITY: { getByName: () => ({ health: mocks.creditHealth }) },
      },
    });
    mocks.d1.mockResolvedValue([{ results: [] }]);
    mocks.creditHealth.mockResolvedValue(true);
    mocks.getCronJobHealth.mockResolvedValue([]);
  });

  it('checks the configured D1 schema and financial Durable Object without contacting Supabase', async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store, must-revalidate');
    expect(await response.json()).toMatchObject({
      status: 'healthy',
      region: 'Cloudflare',
      checks: { database: { status: 'pass', backend: 'cloudflare' } },
    });
    expect(mocks.d1).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining('credit_balance_projection')])
    );
    expect(mocks.creditHealth).toHaveBeenCalledOnce();
    expect(mocks.supabase).not.toHaveBeenCalled();
  });

  it('returns unhealthy when the configured Durable Object cannot read its local SQLite state', async () => {
    mocks.creditHealth.mockRejectedValue(new Error('private storage details'));
    const response = await GET();
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).not.toContain('private storage details');
    expect(JSON.parse(body).checks.database).toMatchObject({
      status: 'fail',
      duration: expect.any(Number),
    });
    expect(mocks.supabase).not.toHaveBeenCalled();
  });
});
