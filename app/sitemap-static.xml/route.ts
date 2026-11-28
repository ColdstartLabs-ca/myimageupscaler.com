/**
 * Static Pages Sitemap Route
 * Contains all static marketing and utility pages
 */

import { NextResponse } from 'next/server';
import { clientEnv } from '@shared/config/env';
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from '@/i18n/config';

const BASE_URL = `https://${clientEnv.PRIMARY_DOMAIN}`;

/**
 * Bump when the static pages change. A per-request timestamp tells crawlers every
 * page changed on every fetch, so they learn to ignore this sitemap's lastmod.
 */
const STATIC_SITEMAP_LASTMOD = '2026-11-28T00:00:00.000Z';

const localeHomepagePages = SUPPORTED_LOCALES.filter(locale => locale !== DEFAULT_LOCALE).map(
  locale => ({
    path: `/${locale}`,
    priority: 0.9,
    changefreq: 'weekly',
  })
);

const staticPages = [
  { path: '/', priority: 1.0, changefreq: 'daily' },
  ...localeHomepagePages,
  { path: '/about', priority: 0.8, changefreq: 'monthly' },
  { path: '/contact', priority: 0.7, changefreq: 'monthly' },
  { path: '/pricing', priority: 0.9, changefreq: 'weekly' },
  { path: '/features', priority: 0.85, changefreq: 'weekly' },
  { path: '/how-it-works', priority: 0.85, changefreq: 'weekly' },
  // /blog is handled by sitemap-blog.xml to avoid duplicates
  { path: '/help', priority: 0.6, changefreq: 'monthly' },
  { path: '/privacy', priority: 0.3, changefreq: 'yearly' },
  { path: '/terms', priority: 0.3, changefreq: 'yearly' },
];

export async function GET() {
  const lastmod = STATIC_SITEMAP_LASTMOD;

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${staticPages
  .map(
    page => `  <url>
    <loc>${BASE_URL}${page.path}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>${page.changefreq}</changefreq>
    <priority>${page.priority}</priority>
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
