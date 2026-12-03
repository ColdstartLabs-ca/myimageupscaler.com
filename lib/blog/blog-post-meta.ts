/**
 * Blog post page metadata helpers.
 *
 * Kept out of the route component so the published/modified dates and the Quick
 * Verdict takeaway are unit-testable without booting a Next.js server component.
 */

export interface IBlogPostDateFields {
  published_at?: string | null;
  created_at?: string | null;
  date?: string | null;
  updated_at?: string | null;
  updatedAt?: string | null;
}

const UNKNOWN_PUBLISHED_DATE = '1970-01-01T00:00:00.000Z';

/** Published date used by the article schema and OG `publishedTime`. */
export function getPostPublishedDate(post: IBlogPostDateFields): string {
  return post.published_at || post.created_at || post.date || UNKNOWN_PUBLISHED_DATE;
}

/**
 * `dateModified` for the article schema and OG `modifiedTime`.
 *
 * Falls back to the published date unless the body metadata carries a parsable
 * timestamp strictly newer than it, so an untouched post never claims an edit.
 */
export function getPostModifiedDate(post: IBlogPostDateFields): string {
  const postDate = getPostPublishedDate(post);
  const updatedAt = post.updated_at || post.updatedAt;
  if (!updatedAt) return postDate;

  const updated = new Date(updatedAt).getTime();
  const published = new Date(postDate).getTime();

  if (Number.isNaN(updated) || Number.isNaN(published) || updated <= published) return postDate;

  return new Date(updated).toISOString();
}

const WORKFLOW_TAKEAWAYS = {
  reviews:
    'Short answer: pick the tool whose export settings match where the image ends up, then compare sharpness at 100% zoom before paying for a plan.',
  tips: 'Short answer: fix the source file first, make the smallest correction that solves the problem, and compare the result at 100% zoom before uploading.',
  workflow:
    'Short answer: start from the sharpest original you have, upscale only to the size the final use needs, and inspect edges and text at 100% zoom before publishing or printing.',
} as const;

/**
 * One-line takeaway for the footer "Quick Verdict" block.
 *
 * Deliberately derived from the category, never from `post.description`: the
 * hero already shows the description, and repeating it reads as a copy-paste.
 */
export function getQuickVerdict(post: { category: string }): string {
  const category = post.category.toLowerCase();

  if (/review|tool/.test(category)) return WORKFLOW_TAKEAWAYS.reviews;
  if (/tip/.test(category)) return WORKFLOW_TAKEAWAYS.tips;

  return WORKFLOW_TAKEAWAYS.workflow;
}
