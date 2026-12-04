import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ context: vi.fn() }));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: mocks.context }));
vi.mock('@shared/config/env', () => ({
  serverEnv: { ENV: 'development', CRON_SECRET: 'secret', SUPABASE_SERVICE_ROLE_KEY: 'key' },
  clientEnv: { SUPABASE_URL: 'https://example.supabase.co' },
}));
const connect = vi.hoisted(() => vi.fn());
vi.mock('pg', () => ({
  Client: class {
    connect = connect;
  },
}));

import { POST } from '@app/api/migrate-blog/route';

it('retires the Postgres DDL migration when the D1 blog backend is configured', async () => {
  mocks.context.mockReturnValue({ env: { BLOG_POSTS_ON_D1: '1', APP_DB: {} } });
  const response = await POST(
    new NextRequest('https://preview.example.test/api/migrate-blog', {
      method: 'POST',
      headers: { 'x-migration-token': 'secret' },
    })
  );
  expect(response.status).toBe(410);
  expect(connect).not.toHaveBeenCalled();
});
