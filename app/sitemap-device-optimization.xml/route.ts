/**
 * Device Optimization Sitemap Route
 * English-only category
 */

import { NextResponse } from 'next/server';
import { getAllDeviceOptimizationPages } from '@/lib/seo/data-loader';
import { clientEnv } from '@shared/config/env';
import {
  generateSitemapHreflangLinks,
  getMostRecentLastUpdated,
  getSitemapResponseHeaders,
} from '@/lib/seo/sitemap-generator';
import { filterEligibleSitemapEntries } from '@/lib/seo/page-eligibility';

const CATEGORY = 'device-optimization' as const;
const BASE_URL = `https://${clientEnv.PRIMARY_DOMAIN}`;

export async function GET() {
  const pages = await getAllDeviceOptimizationPages();
  const eligiblePages = filterEligibleSitemapEntries(
    pages,
    CATEGORY,
    'en',
    page => `/device-optimization/${page.slug}`,
    page => page.lastUpdated
  );

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url>
    <loc>${BASE_URL}/device-optimization</loc>
    <lastmod>${getMostRecentLastUpdated(pages)}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
${generateSitemapHreflangLinks('/device-optimization', CATEGORY).join('\n')}
  </url>
${eligiblePages
  .map(
    page => `  <url>
    <loc>${BASE_URL}/device-optimization/${page.slug}</loc>
    <lastmod>${page.lastUpdated}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
${generateSitemapHreflangLinks(`/device-optimization/${page.slug}`, CATEGORY).join('\n')}${
      page.ogImage
        ? `
    <image:image>
      <image:loc>${page.ogImage.startsWith('http') ? page.ogImage : `${BASE_URL}${page.ogImage}`}</image:loc>
      <image:title>${page.title}</image:title>
    </image:image>`
        : ''
    }
  </url>`
  )
  .join('\n')}
</urlset>`;

  return new NextResponse(xml, { headers: getSitemapResponseHeaders() });
}
