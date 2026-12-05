/**
 * AI Photo Editor Hub Sitemap Route
 * English-only, single hub page (no sub-pages)
 */

import { NextResponse } from 'next/server';
import { clientEnv } from '@shared/config/env';
import { getSitemapResponseHeaders } from '@/lib/seo/sitemap-generator';

const BASE_URL = `https://${clientEnv.PRIMARY_DOMAIN}`;

/** Bump when the hub page changes; a per-request lastmod is ignored by crawlers. */
const AI_PHOTO_EDITOR_SITEMAP_LASTMOD = '2026-11-28T00:00:00.000Z';

export async function GET() {
  const lastmod = AI_PHOTO_EDITOR_SITEMAP_LASTMOD;

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${BASE_URL}/ai-photo-editor</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.9</priority>
  </url>
</urlset>`;

  return new NextResponse(xml, { headers: getSitemapResponseHeaders() });
}
