/**
 * Sitemap `<lastmod>` determinism.
 *
 * A `new Date().toISOString()` lastmod told crawlers every URL changed on every
 * fetch, which teaches Google/Bing to ignore the signal. Every route must derive
 * lastmod from content metadata or a fixed constant, never from the request time.
 */

import { describe, expect, it, vi } from 'vitest';

const { pages, blogPosts } = vi.hoisted(() => ({
  pages: [
    {
      slug: 'fixture-page-one',
      title: 'Fixture page one',
      lastUpdated: '2026-03-05T00:00:00.000Z',
    },
    {
      slug: 'fixture-page-two',
      title: 'Fixture page two',
      lastUpdated: '2026-04-11T00:00:00.000Z',
    },
  ],
  blogPosts: [] as Array<Record<string, unknown>>,
}));

vi.mock('@shared/config/env', () => ({
  clientEnv: {
    BASE_URL: 'https://myimageupscaler.com',
    APP_NAME: 'MyImageUpscaler',
    PRIMARY_DOMAIN: 'myimageupscaler.com',
    TWITTER_HANDLE: 'myimageupscaler',
  },
  serverEnv: { ENV: 'test' },
}));

vi.mock('@/lib/seo/data-loader', () => ({
  getAllBulkToolsPages: async () => pages,
  getAllAIFeaturePages: async () => pages,
  getAllCameraRawPages: async () => pages,
  getAllComparisons: async () => pages,
  getAllDeviceOptimizationPages: async () => pages,
  getAllContentPages: async () => pages,
  getAllPhotoRestorationPages: async () => pages,
  getAllIndustryInsightsPages: async () => pages,
  getAllPlatforms: async () => pages,
}));

vi.mock('@server/services/blog.service', () => ({
  getAllPublishedPosts: async () => blogPosts,
}));

import { GET as getSitemapIndex } from '@/app/sitemap.xml/route';
import { GET as getSitemapBlog } from '@/app/sitemap-blog.xml/route';
import { GET as getSitemapAiPhotoEditor } from '@/app/sitemap-ai-photo-editor.xml/route';
import { GET as getSitemapBulkTools } from '@/app/sitemap-bulk-tools.xml/route';
import { GET as getSitemapAiFeatures } from '@/app/sitemap-ai-features.xml/route';
import { GET as getSitemapCameraRaw } from '@/app/sitemap-camera-raw.xml/route';
import { GET as getSitemapCompare } from '@/app/sitemap-compare.xml/route';
import { GET as getSitemapDeviceOptimization } from '@/app/sitemap-device-optimization.xml/route';
import { GET as getSitemapContent } from '@/app/sitemap-content.xml/route';
import { GET as getSitemapPhotoRestoration } from '@/app/sitemap-photo-restoration.xml/route';
import { GET as getSitemapIndustryInsights } from '@/app/sitemap-industry-insights.xml/route';
import { GET as getSitemapPlatforms } from '@/app/sitemap-platforms.xml/route';
import {
  generateSitemapIndexEntries,
  generateSitemapUrlEntry,
  getMostRecentLastUpdated,
  SITEMAP_FALLBACK_LASTMOD,
} from '@/lib/seo/sitemap-generator';
import { generateLocaleCategorySitemapResponse } from '@/lib/seo/locale-sitemap-handler';

const BASE_URL = 'https://myimageupscaler.com';
const MOST_RECENT_PAGE_DATE = '2026-04-11T00:00:00.000Z';

const lastmods = (xml: string): string[] =>
  [...xml.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map(match => match[1]!);

const urlEntryFor = (xml: string, loc: string): string => {
  const entry = xml
    .split('<url>')
    .find(chunk => chunk.includes(`<loc>${loc}</loc>`) && chunk.includes('</url>'));
  if (!entry) throw new Error(`no <url> entry for ${loc}`);
  return entry;
};

const renderTwice = async (
  get: () => Promise<Response>
): Promise<{
  first: string;
  second: string;
  firstRequestTime: string;
  secondRequestTime: string;
}> => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
    const first = await (await get()).text();
    const firstRequestTime = new Date().toISOString();
    vi.setSystemTime(new Date('2027-02-02T03:04:05.000Z'));
    const second = await (await get()).text();
    const secondRequestTime = new Date().toISOString();
    return { first, second, firstRequestTime, secondRequestTime };
  } finally {
    vi.useRealTimers();
  }
};

const CATEGORY_SITEMAPS: Array<[string, () => Promise<Response>, string]> = [
  ['sitemap-bulk-tools.xml', getSitemapBulkTools, '/bulk-tools'],
  ['sitemap-ai-features.xml', getSitemapAiFeatures, '/ai-features'],
  ['sitemap-camera-raw.xml', getSitemapCameraRaw, '/camera-raw'],
  ['sitemap-compare.xml', getSitemapCompare, '/compare'],
  ['sitemap-device-optimization.xml', getSitemapDeviceOptimization, '/device-optimization'],
  ['sitemap-content.xml', getSitemapContent, '/content'],
  ['sitemap-photo-restoration.xml', getSitemapPhotoRestoration, '/photo-restoration'],
  ['sitemap-industry-insights.xml', getSitemapIndustryInsights, '/industry-insights'],
  ['sitemap-platforms.xml', getSitemapPlatforms, '/platforms'],
];

describe('sitemap index lastmod', () => {
  it('does not stamp child sitemaps with the request time', async () => {
    const { first, second, firstRequestTime, secondRequestTime } =
      await renderTwice(getSitemapIndex);

    expect(first).toBe(second);
    expect(lastmods(first)).toEqual([]);
    expect(first).not.toContain(firstRequestTime);
    expect(first).not.toContain(secondRequestTime);
  });

  it('still lists every child sitemap', async () => {
    const xml = await (await getSitemapIndex()).text();

    expect(xml.match(/<sitemap>/g)).toHaveLength(46);
  });
});

describe.each(CATEGORY_SITEMAPS)('%s category hub lastmod', (_name, get, hubPath) => {
  it('comes from page data instead of the request time', async () => {
    const { first, second, firstRequestTime } = await renderTwice(get);

    expect(first).toBe(second);
    expect(first).not.toContain(firstRequestTime);
    expect(urlEntryFor(first, `${BASE_URL}${hubPath}`)).toContain(
      `<lastmod>${MOST_RECENT_PAGE_DATE}</lastmod>`
    );
  });
});

describe('sitemap-ai-photo-editor.xml lastmod', () => {
  it('uses a fixed constant instead of the request time', async () => {
    const { first, second, firstRequestTime, secondRequestTime } =
      await renderTwice(getSitemapAiPhotoEditor);

    expect(first).toBe(second);
    expect(first).not.toContain(firstRequestTime);
    expect(first).not.toContain(secondRequestTime);

    const [lastmod] = lastmods(first);
    expect(new Date(lastmod!).toISOString()).toBe(lastmod);
    expect(new Date(lastmod!).getTime()).toBeLessThanOrEqual(Date.now());
  });
});

describe('sitemap-blog.xml lastmod', () => {
  const post = (overrides: Record<string, unknown>) => ({
    slug: 'edited-post',
    title: 'Edited post',
    description: 'A post',
    date: '2026-02-01T10:00:00.000Z',
    author: 'MyImageUpscaler Team',
    category: 'Guides',
    tags: [],
    readingTime: '5 min read',
    ...overrides,
  });

  const resetPosts = (posts: Array<Record<string, unknown>>) => {
    blogPosts.length = 0;
    blogPosts.push(...posts);
  };

  it('uses the post updatedAt when it is newer than the published date', async () => {
    resetPosts([post({ updatedAt: '2026-02-10T09:30:00.000Z' })]);

    const xml = await (await getSitemapBlog()).text();

    expect(urlEntryFor(xml, `${BASE_URL}/blog/edited-post`)).toContain(
      '<lastmod>2026-02-10T09:30:00.000Z</lastmod>'
    );
  });

  it('falls back to the published date for untouched posts', async () => {
    resetPosts([post({})]);

    const xml = await (await getSitemapBlog()).text();

    expect(urlEntryFor(xml, `${BASE_URL}/blog/edited-post`)).toContain(
      '<lastmod>2026-02-01T10:00:00.000Z</lastmod>'
    );
  });

  it('ignores an updatedAt older than or equal to the published date', async () => {
    resetPosts([
      post({ slug: 'older-update', updatedAt: '2026-01-01T00:00:00.000Z' }),
      post({ slug: 'same-update', updatedAt: '2026-02-01T10:00:00.000Z' }),
    ]);

    const xml = await (await getSitemapBlog()).text();

    expect(urlEntryFor(xml, `${BASE_URL}/blog/older-update`)).toContain(
      '<lastmod>2026-02-01T10:00:00.000Z</lastmod>'
    );
    expect(urlEntryFor(xml, `${BASE_URL}/blog/same-update`)).toContain(
      '<lastmod>2026-02-01T10:00:00.000Z</lastmod>'
    );
  });

  it('ignores an unparsable updatedAt', async () => {
    resetPosts([post({ updatedAt: 'yesterday' })]);

    const xml = await (await getSitemapBlog()).text();

    expect(urlEntryFor(xml, `${BASE_URL}/blog/edited-post`)).toContain(
      '<lastmod>2026-02-01T10:00:00.000Z</lastmod>'
    );
  });

  it('derives the /blog listing lastmod from the newest post', async () => {
    resetPosts([
      post({ slug: 'a', date: '2026-01-05T00:00:00.000Z' }),
      post({ slug: 'b', date: '2026-03-09T00:00:00.000Z', updatedAt: '2026-03-20T00:00:00.000Z' }),
    ]);

    const xml = await (await getSitemapBlog()).text();

    expect(urlEntryFor(xml, `${BASE_URL}/blog`)).toContain(
      '<lastmod>2026-03-20T00:00:00.000Z</lastmod>'
    );
  });

  it('does not stamp the listing entry with the request time when no post exists', async () => {
    resetPosts([]);

    const { first, second, firstRequestTime, secondRequestTime } =
      await renderTwice(getSitemapBlog);

    expect(first).toBe(second);
    expect(first).not.toContain(firstRequestTime);
    expect(first).not.toContain(secondRequestTime);

    const [listingLastmod] = lastmods(first);
    expect(new Date(listingLastmod!).toISOString()).toBe(listingLastmod);
    expect(new Date(listingLastmod!).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('produces identical XML on repeated requests', async () => {
    resetPosts([post({ updatedAt: '2026-02-10T09:30:00.000Z' })]);

    const { first, second } = await renderTwice(getSitemapBlog);

    expect(first).toBe(second);
  });
});

describe('generateLocaleCategorySitemapResponse lastmod', () => {
  it('derives the locale category entry lastmod from page data', async () => {
    const localePages = [
      { slug: 'fixture-one', lastUpdated: '2026-03-05T00:00:00.000Z', title: 'One' },
      { slug: 'fixture-two', lastUpdated: '2026-04-11T00:00:00.000Z', title: 'Two' },
    ];

    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
      const first = await generateLocaleCategorySitemapResponse(
        'es',
        'alternatives',
        'alternatives',
        localePages,
        0.75
      ).text();
      vi.setSystemTime(new Date('2027-02-02T03:04:05.000Z'));
      const second = await generateLocaleCategorySitemapResponse(
        'es',
        'alternatives',
        'alternatives',
        localePages,
        0.75
      ).text();

      expect(first).toBe(second);
      expect(urlEntryFor(first, `${BASE_URL}/es/alternatives`)).toContain(
        `<lastmod>${MOST_RECENT_PAGE_DATE}</lastmod>`
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('sitemap-generator lastmod fallbacks', () => {
  it('does not default a missing lastModified to the request time', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
      const first = generateSitemapUrlEntry({ path: '/about' });
      vi.setSystemTime(new Date('2027-02-02T03:04:05.000Z'));
      const second = generateSitemapUrlEntry({ path: '/about' });

      expect(first).toBe(second);
      expect(first).not.toContain('2027-02-02T03:04:05.000Z');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not stamp generated index entries with the request time', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
      const first = generateSitemapIndexEntries('tools');
      vi.setSystemTime(new Date('2027-02-02T03:04:05.000Z'));
      const second = generateSitemapIndexEntries('tools');

      expect(first.map(entry => entry.lastmod)).toEqual(second.map(entry => entry.lastmod));
      expect(new Set(first.map(entry => entry.lastmod)).size).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('defaults getMostRecentLastUpdated([]) to SITEMAP_FALLBACK_LASTMOD rather than request time', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
      expect(getMostRecentLastUpdated([])).toBe(SITEMAP_FALLBACK_LASTMOD);
      vi.setSystemTime(new Date('2027-02-02T03:04:05.000Z'));
      expect(getMostRecentLastUpdated([])).toBe(SITEMAP_FALLBACK_LASTMOD);
    } finally {
      vi.useRealTimers();
    }
  });
});
