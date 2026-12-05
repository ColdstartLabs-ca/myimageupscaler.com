/**
 * Blog Sitemap Route
 * Contains all published blog posts from both static JSON and Supabase database
 */

import { NextResponse } from 'next/server';
import { getAllPublishedPosts } from '@server/services/blog.service';
import { clientEnv } from '@shared/config/env';
import { BLOCKED_BLOG_SLUGS } from '@shared/constants/blocked-blog-slugs';

const BASE_URL = `https://${clientEnv.PRIMARY_DOMAIN}`;

/**
 * Lastmod for the /blog listing when no post carries a usable date.
 * Bump only when the listing page itself changes; a per-request timestamp would
 * tell crawlers the listing changed on every fetch.
 */
const BLOG_LISTING_LASTMOD_FALLBACK = '2026-11-28T00:00:00.000Z';

/**
 * Escape special XML characters
 */
function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Milliseconds for a parsable date, or null so callers can fall back. */
function toTimestamp(value?: string): number | null {
  if (!value) return null;

  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

/**
 * Post lastmod: the real edit time when it is valid and not older than the
 * published date, otherwise the published date.
 */
function getPostLastmod(post: { date: string; updatedAt?: string }): string {
  const published = toTimestamp(post.date);
  if (published === null) return BLOG_LISTING_LASTMOD_FALLBACK;

  const updated = toTimestamp(post.updatedAt);

  return new Date(updated !== null && updated >= published ? updated : published).toISOString();
}

/** The /blog listing changes when its newest post does. */
function getListingLastmod(posts: Array<{ date: string; updatedAt?: string }>): string {
  const newest = posts.reduce((latest, post) => {
    return Math.max(latest, toTimestamp(getPostLastmod(post)) ?? 0);
  }, 0);

  return newest > 0 ? new Date(newest).toISOString() : BLOG_LISTING_LASTMOD_FALLBACK;
}

export async function GET() {
  const allPosts = await getAllPublishedPosts();
  const posts = allPosts.filter(post => !BLOCKED_BLOG_SLUGS.has(post.slug));

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url>
    <loc>${BASE_URL}/blog</loc>
    <lastmod>${getListingLastmod(posts)}</lastmod>
    <changefreq>daily</changefreq>
    <priority>0.8</priority>
  </url>
${posts
  .map(
    post => `  <url>
    <loc>${BASE_URL}/blog/${post.slug}</loc>
    <lastmod>${getPostLastmod(post)}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.7</priority>${
      post.image
        ? `
    <image:image>
      <image:loc>${escapeXml(post.image.startsWith('http') ? post.image : `${BASE_URL}${post.image}`)}</image:loc>
      <image:title>${escapeXml(post.title)}</image:title>
    </image:image>`
        : ''
    }
  </url>`
  )
  .join('\n')}
</urlset>`;

  return new NextResponse(xml, {
    headers: {
      'Content-Type': 'application/xml',
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
    },
  });
}
