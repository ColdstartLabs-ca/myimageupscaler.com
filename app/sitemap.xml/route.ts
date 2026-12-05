/**
 * Sitemap Index Route
 * Based on PRD-PSEO-04 Section 1.2: Sitemap Index Implementation
 *
 * Generates a sitemap index with one sitemap per category.
 * Localized categories have additional per-locale sitemaps for explicit URL submission.
 * Each sitemap contains URLs with hreflang links for multi-language support.
 */

import { NextResponse } from 'next/server';
import { clientEnv } from '@shared/config/env';
import { SUPPORTED_LOCALES, DEFAULT_LOCALE } from '@/i18n/config';
import {
  ALL_CATEGORIES,
  LOCALIZED_CATEGORIES,
  isTranslatedPair,
} from '@/lib/seo/localization-config';

const BASE_URL = `https://${clientEnv.PRIMARY_DOMAIN}`;

/** Child sitemaps outside the pSEO category list. */
const NON_PSEO_SITEMAPS = ['static', 'blog'];

/**
 * Generate sitemap index with:
 * - One English sitemap per category that has a routed child sitemap
 * - One locale-specific sitemap per localized category × non-English locale
 *
 * No `<lastmod>` on the child entries: Sitemaps 0.9 makes it optional, and the
 * only value this route could produce is the request time, which tells crawlers
 * that every child sitemap changed on every fetch.
 */
export async function GET() {
  const sitemapNames: string[] = [];

  // English (canonical) sitemap for every category whose pages are indexable,
  // plus the non-pSEO sitemaps. Derived from ALL_CATEGORIES so a category with
  // no translated locale pair (scale, free, guides) still gets listed.
  for (const category of ALL_CATEGORIES) {
    sitemapNames.push(`sitemap-${category}.xml`);
  }

  for (const category of NON_PSEO_SITEMAPS) {
    sitemapNames.push(`sitemap-${category}.xml`);
  }

  // Locale-specific sitemaps for non-English locales with a measured translation
  for (const category of LOCALIZED_CATEGORIES) {
    for (const locale of SUPPORTED_LOCALES) {
      if (locale !== DEFAULT_LOCALE && isTranslatedPair(category, locale)) {
        sitemapNames.push(`sitemap-${category}-${locale}.xml`);
      }
    }
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapNames
  .map(
    name => `  <sitemap>
    <loc>${BASE_URL}/${name}</loc>
  </sitemap>`
  )
  .join('\n')}
</sitemapindex>`;

  return new NextResponse(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400',
    },
  });
}
