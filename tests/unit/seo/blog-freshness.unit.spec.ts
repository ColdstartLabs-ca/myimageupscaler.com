/**
 * Blog freshness signals.
 *
 * The template claimed `dateModified === datePublished` for every post, so a
 * real Supabase edit never reached `BlogPosting.dateModified` or the OG
 * `modifiedTime`. Body metadata is preferred, but only when it is a valid ISO
 * timestamp strictly newer than the published date.
 */

import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getPostModifiedDate, getPostPublishedDate } from '@lib/blog/blog-post-meta';
import type { IBlogPostMeta } from '@shared/validation/blog.schema';

const { from, serverEnv } = vi.hoisted(() => ({
  from: vi.fn(),
  serverEnv: { SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key' },
}));

vi.mock('@server/supabase/supabaseAdmin', () => ({
  supabaseAdmin: { from },
}));

vi.mock('@shared/config/env', () => ({ serverEnv, clientEnv: { PRIMARY_DOMAIN: 'example.com' } }));

const PUBLISHED = '2026-02-01T10:00:00.000Z';
const UPDATED = '2026-02-10T09:30:00.000Z';

describe('getPostPublishedDate', () => {
  it('prefers published_at, then created_at, then date', () => {
    expect(getPostPublishedDate({ published_at: PUBLISHED, created_at: UPDATED })).toBe(PUBLISHED);
    expect(getPostPublishedDate({ created_at: UPDATED })).toBe(UPDATED);
    expect(getPostPublishedDate({ date: UPDATED })).toBe(UPDATED);
  });
});

describe('getPostModifiedDate', () => {
  it('returns updated_at when it is a valid timestamp newer than the post date', () => {
    expect(getPostModifiedDate({ published_at: PUBLISHED, updated_at: UPDATED })).toBe(
      new Date(UPDATED).toISOString()
    );
  });

  it('accepts the camelCase updatedAt shape returned for listings', () => {
    expect(getPostModifiedDate({ date: PUBLISHED, updatedAt: UPDATED })).toBe(
      new Date(UPDATED).toISOString()
    );
  });

  it('falls back to the published date for untouched posts', () => {
    expect(getPostModifiedDate({ published_at: PUBLISHED })).toBe(PUBLISHED);
  });

  it('ignores an updated date equal to or older than the published date', () => {
    expect(getPostModifiedDate({ published_at: PUBLISHED, updated_at: PUBLISHED })).toBe(PUBLISHED);
    expect(
      getPostModifiedDate({ published_at: PUBLISHED, updated_at: '2026-01-01T00:00:00.000Z' })
    ).toBe(PUBLISHED);
  });

  it('ignores an updated date that is not a parsable timestamp', () => {
    expect(getPostModifiedDate({ published_at: PUBLISHED, updated_at: 'yesterday' })).toBe(
      PUBLISHED
    );
  });
});

describe('blog listing freshness metadata', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('selects updated_at and exposes it as updatedAt', async () => {
    const query = { select: vi.fn(), eq: vi.fn(), order: vi.fn() };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.order.mockResolvedValue({
      data: [
        {
          slug: 'db-post-with-edit',
          title: 'DB post',
          description: 'A database post',
          published_at: PUBLISHED,
          created_at: PUBLISHED,
          updated_at: UPDATED,
          author: 'MyImageUpscaler Team',
          category: 'Guides',
          tags: ['upscaling'],
          featured_image_url: null,
          reading_time: '4 min read',
        },
      ],
      error: null,
    });
    from.mockReturnValue(query);

    const { getAllPublishedPosts } = await import('@server/services/blog.service');
    const posts = (await getAllPublishedPosts()) as IBlogPostMeta[];
    const post = posts.find(candidate => candidate.slug === 'db-post-with-edit');

    expect(query.select).toHaveBeenCalledWith(expect.stringContaining('updated_at'));
    expect(post?.updatedAt).toBe(UPDATED);
  });

  it('keeps static posts working when they omit updatedAt', async () => {
    const query = { select: vi.fn(), eq: vi.fn(), order: vi.fn() };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.order.mockResolvedValue({ data: [], error: null });
    from.mockReturnValue(query);

    const { getAllPublishedPosts } = await import('@server/services/blog.service');
    const staticPost: IBlogPostMeta = {
      slug: 'how-to-upscale-images-without-losing-quality',
      title: 'Static post',
      description: 'A static post',
      date: PUBLISHED,
      author: 'MyImageUpscaler Team',
      category: 'Guides',
      tags: [],
      readingTime: '5 min read',
    };

    const posts = await getAllPublishedPosts();
    const post = posts.find(candidate => candidate.slug === staticPost.slug);

    expect(post).toBeDefined();
    expect(post?.updatedAt).toBeUndefined();
  });
});

describe('blog post template freshness wiring', () => {
  const pageSource = fs.readFileSync(
    path.resolve(process.cwd(), 'app/[locale]/blog/[slug]/page.tsx'),
    'utf8'
  );

  it('derives the modified date instead of copying the published date', () => {
    expect(pageSource).toContain('getPostModifiedDate');
    expect(pageSource).toContain('dateModified: modifiedDate');
  });

  it('wires OG modifiedTime from the real modified date', () => {
    expect(pageSource).toContain('modifiedTime');
    expect(pageSource).toContain('modifiedDate !== postDate');
  });

  it('passes the modified date to the hero section', () => {
    expect(pageSource).toContain('updatedDate=');
  });
});
