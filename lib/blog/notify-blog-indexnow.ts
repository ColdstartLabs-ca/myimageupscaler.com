/**
 * IndexNow notification for blog publish/update.
 *
 * Bing (which distributes to the other participating engines) only learns about
 * a new or edited post when the CMS API tells it. This helper owns the policy:
 * announce the public URL only for published, indexable posts that the
 * consolidation manifest does not block, and never let a submission failure
 * break the API response.
 */

import { clientEnv } from '@shared/config/env';
import { BLOCKED_BLOG_SLUGS, isNoindexBlogSlug } from '@shared/constants/blocked-blog-slugs';
import { submitUrl } from '@lib/seo/indexnow';

export interface IBlogIndexNowPost {
  slug: string;
  status?: string;
}

/** Public URL to announce, or null when the post must not be submitted. */
export function getBlogIndexNowUrl(post: IBlogIndexNowPost): string | null {
  if (post.status !== 'published') return null;
  if (!post.slug || BLOCKED_BLOG_SLUGS.has(post.slug) || isNoindexBlogSlug(post.slug)) return null;

  return `https://${clientEnv.PRIMARY_DOMAIN}/blog/${post.slug}`;
}

/**
 * Submit a published blog post to IndexNow. Resolves false when the post is
 * skipped or the submission fails; it never throws.
 */
export async function notifyBlogIndexNow(post: IBlogIndexNowPost): Promise<boolean> {
  const url = getBlogIndexNowUrl(post);
  if (!url) return false;

  try {
    const result = await submitUrl(url);
    return result.success;
  } catch (error) {
    console.error(
      `[IndexNow] Blog notification failed for ${post.slug}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return false;
  }
}
