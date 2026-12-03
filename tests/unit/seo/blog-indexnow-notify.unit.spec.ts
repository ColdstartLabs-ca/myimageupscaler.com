/**
 * IndexNow notification on blog publish/update.
 *
 * Bing was only told about new or edited posts by hand. The API routes now
 * announce the public URL, but only for posts that are actually published,
 * indexable, and not blocked by the consolidation manifest — and a failed
 * submission must never break the API response.
 */

import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { submitUrl } = vi.hoisted(() => ({ submitUrl: vi.fn() }));

vi.mock('@lib/seo/indexnow', () => ({ submitUrl }));

vi.mock('@shared/config/env', () => ({
  clientEnv: { PRIMARY_DOMAIN: 'myimageupscaler.com' },
  serverEnv: {},
}));

import { getBlogIndexNowUrl, notifyBlogIndexNow } from '@lib/blog/notify-blog-indexnow';

const PUBLISHED_POST = {
  slug: 'how-to-upscale-images-without-losing-quality',
  status: 'published',
};

const sourceOf = (relativePath: string): string =>
  fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf8');

describe('getBlogIndexNowUrl', () => {
  it('builds the public blog URL for a published, indexable post', () => {
    expect(getBlogIndexNowUrl(PUBLISHED_POST)).toBe(
      'https://myimageupscaler.com/blog/how-to-upscale-images-without-losing-quality'
    );
  });

  it('skips drafts', () => {
    expect(getBlogIndexNowUrl({ ...PUBLISHED_POST, status: 'draft' })).toBeNull();
  });

  it('skips posts that the consolidation manifest blocks', () => {
    expect(
      getBlogIndexNowUrl({ slug: 'photo-enhancement-upscaling-vs-quality', status: 'published' })
    ).toBeNull();
  });

  it('skips noindex posts', () => {
    expect(getBlogIndexNowUrl({ slug: 'windows-11-snap-layouts', status: 'published' })).toBeNull();
    expect(
      getBlogIndexNowUrl({ slug: 'social-media-image-sizes-guide-2025', status: 'published' })
    ).toBeNull();
  });
});

describe('notifyBlogIndexNow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('submits the URL for a published post', async () => {
    submitUrl.mockResolvedValue({ success: true });

    await expect(notifyBlogIndexNow(PUBLISHED_POST)).resolves.toBe(true);

    expect(submitUrl).toHaveBeenCalledTimes(1);
    expect(submitUrl).toHaveBeenCalledWith(
      'https://myimageupscaler.com/blog/how-to-upscale-images-without-losing-quality'
    );
  });

  it('does not submit for drafts, blocked or noindex slugs', async () => {
    await notifyBlogIndexNow({ ...PUBLISHED_POST, status: 'draft' });
    await notifyBlogIndexNow({
      slug: 'photo-enhancement-upscaling-vs-quality',
      status: 'published',
    });
    await notifyBlogIndexNow({ slug: 'windows-11-snap-layouts', status: 'published' });

    expect(submitUrl).not.toHaveBeenCalled();
  });

  it('swallows IndexNow failures instead of throwing', async () => {
    submitUrl.mockRejectedValue(new Error('bing unavailable'));

    await expect(notifyBlogIndexNow(PUBLISHED_POST)).resolves.toBe(false);
  });
});

describe('blog API wiring', () => {
  it('notifies after revalidation on a published PATCH', () => {
    const patchSource = sourceOf('app/api/blog/posts/[slug]/route.ts');

    expect(patchSource).toContain("from '@lib/blog/notify-blog-indexnow'");
    expect(patchSource).toContain("post.status === 'published'");
    expect(patchSource).toContain('notifyBlogIndexNow(post)');
    expect(patchSource.indexOf('await revalidateBlogPaths(slug)')).toBeLessThan(
      patchSource.indexOf('notifyBlogIndexNow(post)')
    );
  });

  it('notifies after publishing a draft', () => {
    const publishSource = sourceOf('app/api/blog/posts/[slug]/publish/route.ts');

    expect(publishSource).toContain("from '@lib/blog/notify-blog-indexnow'");
    expect(publishSource).toContain('notifyBlogIndexNow(post)');
    expect(publishSource.indexOf('await revalidateBlogPaths(slug)')).toBeLessThan(
      publishSource.indexOf('notifyBlogIndexNow(post)')
    );
  });
});
