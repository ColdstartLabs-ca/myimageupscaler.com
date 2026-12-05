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

describe('anonymous HTML cacheability', () => {
  beforeEach(() => vi.clearAllMocks());

  it('should not set any cookie when an anonymous visitor requests a page route', async () => {
    const { handlePageAuth } = await import('@lib/middleware/auth');
    (handlePageAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
      user: null,
      response: NextResponse.next(),
    });
    const { middleware } = await import('../../../middleware');
    const response = await middleware(new NextRequest('http://localhost/pricing'));

    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it.each([
    ['a geo-detected locale-less page', 'http://localhost/pricing', { 'CF-IPCountry': 'PT' }],
    ['an explicitly localized public page', 'http://localhost/fr/pricing', {}],
  ])('should keep %s cookie-free', async (_label, url, headers) => {
    const { handlePageAuth } = await import('@lib/middleware/auth');
    (handlePageAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
      user: null,
      response: NextResponse.next(),
    });
    const { middleware } = await import('../../../middleware');
    const response = await middleware(new NextRequest(url, { headers }));

    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('should preserve auth cookies returned by the session middleware', async () => {
    const { handlePageAuth } = await import('@lib/middleware/auth');
    const authResponse = NextResponse.next();
    authResponse.cookies.set('better-auth.session_token', 'session');
    (handlePageAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
      user: { id: 'user-1' },
      response: authResponse,
    });
    const { middleware } = await import('../../../middleware');
    const response = await middleware(new NextRequest('http://localhost/fr/dashboard'));

    expect(response.headers.getSetCookie()).toEqual(
      expect.arrayContaining([expect.stringContaining('better-auth.session_token=session')])
    );
  });
});
