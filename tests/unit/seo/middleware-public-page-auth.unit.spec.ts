import { describe, test, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

vi.mock('@server/rateLimit', () => ({
  rateLimit: { limit: vi.fn() },
  publicRateLimit: { limit: vi.fn() },
}));

vi.mock('@shared/config/env', () => ({
  clientEnv: {
    PRIMARY_DOMAIN: 'myimageupscaler.com',
  },
  serverEnv: {
    ENV: 'test',
    NODE_ENV: 'test',
    BASE_URL: 'http://localhost',
    AMPLITUDE_API_KEY: 'test_amplitude_api_key',
  },
  isDevelopment: () => false,
}));

vi.mock('@lib/middleware/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('@lib/middleware/auth')>()),
  handlePageAuth: vi.fn(),
}));

describe('pSEO middleware auth CPU guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('does not read the session for public unlocalized pSEO pages', async () => {
    const { middleware } = await import('../../../middleware');
    const { handlePageAuth } = await import('@lib/middleware/auth');

    const request = new NextRequest('http://localhost/tools/ai-image-upscaler', {
      method: 'GET',
    });

    const response = await middleware(request);

    expect(handlePageAuth).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
  });

  test('still reads the session for locale-prefixed dashboard routes', async () => {
    const { middleware } = await import('../../../middleware');
    const { handlePageAuth } = await import('@lib/middleware/auth');
    (handlePageAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
      user: { id: 'user-123', email: 'test@example.com' },
      response: NextResponse.next(),
    });

    const request = new NextRequest('http://localhost/pt/dashboard', {
      method: 'GET',
    });

    const response = await middleware(request);

    expect(handlePageAuth).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
  });
});
