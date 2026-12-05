import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

vi.mock('@server/rateLimit', () => ({
  rateLimit: { limit: vi.fn() },
  publicRateLimit: { limit: vi.fn() },
}));
vi.mock('@shared/config/env', () => ({
  clientEnv: {},
  serverEnv: { ENV: 'test', AMPLITUDE_API_KEY: 'test_amplitude_api_key' },
  isDevelopment: () => false,
}));
vi.mock('@lib/middleware/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('@lib/middleware/auth')>()),
  handlePageAuth: vi.fn(),
}));

describe('/en mirror redirects', () => {
  beforeEach(async () => {
    const { handlePageAuth } = await import('@lib/middleware/auth');
    (handlePageAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
      user: null,
      response: NextResponse.next(),
    });
  });

  it('should 301 /en/scale/2k-upscaler to the root equivalent', async () => {
    const { middleware } = await import('../../../middleware');
    const response = await middleware(new NextRequest('http://localhost/en/scale/2k-upscaler'));

    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe('http://localhost/scale/2k-upscaler');
  });

  it('should preserve multiple query parameters', async () => {
    const { middleware } = await import('../../../middleware');
    const response = await middleware(new NextRequest('http://localhost/en/blog?page=43&x=1'));

    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe('http://localhost/blog?page=43&x=1');
  });
});
