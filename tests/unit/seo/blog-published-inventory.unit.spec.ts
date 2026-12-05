import { beforeEach, describe, expect, it, vi } from 'vitest';

const { serverEnv, configuredApplicationDatabase } = vi.hoisted(() => ({
  configuredApplicationDatabase: vi.fn(),
  serverEnv: {},
}));

vi.mock('@server/cloudflare/account-database', () => ({ configuredApplicationDatabase }));

vi.mock('@shared/config/env', () => ({ serverEnv }));

function emptyDatabase() {
  return {
    prepare: vi.fn((sql: string) => sql),
    batch: vi.fn().mockResolvedValue([{ results: [] }]),
  };
}

describe('published blog inventory', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    configuredApplicationDatabase.mockReturnValue(emptyDatabase());
  });

  it('keeps consolidated and blocklisted posts out of list results', async () => {
    const { getAllPublishedPosts } = await import('@server/services/blog.service');
    const slugs = (await getAllPublishedPosts()).map(post => post.slug);

    expect(slugs).not.toContain('social-media-image-sizes-guide-2025');
    expect(slugs).toContain('dalle-3-image-enhancement-guide');
  });

  it('combines D1 inventory with static posts and preserves static precedence on list surfaces', async () => {
    const published = {
      slug: 'preview-d1-blog-inventory',
      title: 'Preview D1 entry',
      description: 'Synthetic listing record',
      published_at: '2026-12-01T00:00:00.000Z',
      created_at: '2026-11-20T00:00:00.000Z',
      author: 'Fixture',
      category: 'Test',
      tags: '["cloudflare"]',
    };
    const d1Rows = [
      published,
      {
        ...published,
        slug: 'dalle-3-image-enhancement-guide',
        title: 'Must not replace MDX title',
      },
      { ...published, slug: 'social-media-image-sizes-guide-2025' },
    ];
    const prepare = vi.fn((sql: string) => sql);
    const batch = vi.fn().mockResolvedValue([{ results: d1Rows }]);
    configuredApplicationDatabase.mockReturnValue({ prepare, batch });
    const { getAllPublishedPosts, getAllPublishedSlugsStrict } =
      await import('@server/services/blog.service');

    await expect(getAllPublishedSlugsStrict()).resolves.toContain(published.slug);
    const posts = await getAllPublishedPosts();
    expect(posts.find(post => post.slug === published.slug)?.tags).toEqual(['cloudflare']);
    expect(posts.find(post => post.slug === 'dalle-3-image-enhancement-guide')?.title).not.toBe(
      'Must not replace MDX title'
    );
    expect(posts.map(post => post.slug)).not.toContain('social-media-image-sizes-guide-2025');
    expect(prepare.mock.calls.every(([sql]) => sql.includes("status = 'published'"))).toBe(true);
  });

  it('fails closed when the selected D1 inventory is unavailable', async () => {
    configuredApplicationDatabase.mockReturnValue({
      prepare: vi.fn(),
      batch: vi.fn().mockRejectedValue(new Error('D1 fixture unavailable')),
    });
    const { getAllPublishedSlugsStrict } = await import('@server/services/blog.service');
    await expect(getAllPublishedSlugsStrict()).rejects.toThrow(
      /Published blog inventory unavailable.*D1 fixture unavailable/
    );
  });

  it('keeps static generation working when the database inventory is unavailable', async () => {
    configuredApplicationDatabase.mockReturnValue({
      prepare: vi.fn(),
      batch: vi.fn().mockRejectedValue(new Error('database connection unavailable')),
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const { getAllPublishedSlugs } = await import('@server/services/blog.service');

    const slugs = await getAllPublishedSlugs();

    expect(slugs.length).toBeGreaterThan(0);
  });
});
