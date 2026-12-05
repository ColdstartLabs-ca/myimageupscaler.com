/**
 * Unit Tests: 3-Kings Strategy Sitemap Route
 *
 * Verifies that the sitemap:
 * - Returns valid XML for the latest completed refresh batch (selected in D1)
 * - Returns an empty sitemap when no entries exist or the read fails
 * - Sets the expected cache headers
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// --- Mocks (declared before imports) ---

const configuredApplicationDatabase = vi.hoisted(() => vi.fn());
vi.mock('@server/cloudflare/account-database', () => ({ configuredApplicationDatabase }));

vi.mock('@shared/config/env', () => ({
  clientEnv: {
    PRIMARY_DOMAIN: 'myimageupscaler.com',
  },
  serverEnv: {},
}));

// --- Imports (after mocks) ---
import { GET } from '@/app/3-kings-strategy-sitemap.xml/route';

const MOCK_ENTRIES = [
  {
    url: 'https://myimageupscaler.com/blog/how-to-upscale-images',
    opportunity_score: 0.85,
    last_refreshed_at: '2026-04-01T00:00:00.000Z',
  },
  {
    url: 'https://myimageupscaler.com/blog/best-ai-upscaler',
    opportunity_score: 0.6,
    last_refreshed_at: '2026-04-01T00:00:00.000Z',
  },
];

const CACHE_CONTROL = 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400';

function useEntries(entries: unknown[] | Error) {
  const statement = {};
  const prepare = vi.fn().mockReturnValue(statement);
  const batch =
    entries instanceof Error
      ? vi.fn().mockRejectedValue(entries)
      : vi.fn().mockResolvedValue([{ results: entries }]);
  configuredApplicationDatabase.mockReturnValue({ prepare, batch });
  return { prepare, batch, statement };
}

describe('GET /3-kings-strategy-sitemap.xml', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the latest completed D1 batch with XML escaping and the public cache headers', async () => {
    const entry = { ...MOCK_ENTRIES[0], url: 'https://myimageupscaler.com/blog/fixture?a=1&b=2' };
    const { prepare, batch, statement } = useEntries([entry]);

    const response = await GET();

    expect(prepare).toHaveBeenCalledWith(
      expect.stringMatching(/job_type = 'three_kings_sitemap_refresh' AND status = 'completed'/)
    );
    expect(batch).toHaveBeenCalledWith([statement]);
    const xml = await response.text();
    expect(xml).toContain('<loc>https://myimageupscaler.com/blog/fixture?a=1&amp;b=2</loc>');
    expect(xml).not.toContain('?a=1&b=2');
    expect(response.headers.get('cache-control')).toContain('s-maxage=3600');
  });

  describe('Happy path', () => {
    it('returns valid XML for the latest completed refresh batch', async () => {
      useEntries(MOCK_ENTRIES);

      const response = await GET();
      const xml = await response.text();

      expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
      expect(xml).toContain('<urlset');
      expect(xml).toContain('<url>');
      expect(xml).toContain('<loc>https://myimageupscaler.com/blog/how-to-upscale-images</loc>');
      expect(xml).toContain('<loc>https://myimageupscaler.com/blog/best-ai-upscaler</loc>');
      expect(xml).toContain('<priority>');
      expect(xml).toContain('<lastmod>');
    });

    it('maps opportunity_score to sitemap priority correctly', async () => {
      useEntries([
        {
          url: 'https://myimageupscaler.com/blog/high-score',
          opportunity_score: 0.9,
          last_refreshed_at: '2026-04-01T00:00:00.000Z',
        },
        {
          url: 'https://myimageupscaler.com/blog/low-score',
          opportunity_score: 0.05, // below 0.1 minimum, should be clamped to 0.1
          last_refreshed_at: '2026-04-01T00:00:00.000Z',
        },
      ]);

      const xml = await (await GET()).text();

      expect(xml).toContain('<priority>0.9</priority>');
      expect(xml).toContain('<priority>0.1</priority>'); // clamped
    });
  });

  describe('Empty sitemap cases', () => {
    it('returns an empty sitemap when no completed refresh has entries', async () => {
      useEntries([]);

      const xml = await (await GET()).text();

      expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
      expect(xml).toContain('<urlset');
      expect(xml).not.toContain('<url>');
    });
  });

  describe('Cache headers', () => {
    it('sets the expected cache headers', async () => {
      useEntries(MOCK_ENTRIES);

      const response = await GET();

      expect(response.headers.get('Content-Type')).toBe('application/xml');
      expect(response.headers.get('Cache-Control')).toBe(CACHE_CONTROL);
    });

    it('sets cache headers even for the empty sitemap response', async () => {
      useEntries([]);

      const response = await GET();

      expect(response.headers.get('Content-Type')).toBe('application/xml');
      expect(response.headers.get('Cache-Control')).toBe(CACHE_CONTROL);
    });
  });

  describe('Error resilience', () => {
    it('returns an empty sitemap when the D1 read throws', async () => {
      useEntries(new Error('DB connection failed'));

      const xml = await (await GET()).text();

      expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
      expect(xml).toContain('<urlset');
      expect(xml).not.toContain('<url>');
    });

    it('returns an empty sitemap when the D1 binding is unavailable', async () => {
      configuredApplicationDatabase.mockImplementation(() => {
        throw new Error('D1 application database binding is unavailable');
      });

      const response = await GET();

      expect(await response.text()).not.toContain('<url>');
      expect(response.headers.get('Cache-Control')).toBe(CACHE_CONTROL);
    });
  });
});
