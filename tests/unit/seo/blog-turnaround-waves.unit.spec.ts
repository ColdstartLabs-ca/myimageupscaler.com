/**
 * 2026-12 marketing turnaround prune waves
 * (docs/PRDs/seo/marketing-turnaround-2026-12-outrank-and-growth.md, Section 5).
 *
 * Wave 0 (3 off-topic noindex) + Wave 1 (26 zero-click 301s, 20 noindex) + Wave 2
 * (32 one-to-two-click 301s, 28 zero-conversion noindex) must be
 * blocked from sitemaps/lists, 301 in both plain and locale form, never chain,
 * never overlap the 2026-11-21 consolidation and never touch the 41 protected
 * winners or the experiment-locked posts.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { BLOCKED_BLOG_SLUGS, isNoindexBlogSlug } from '@shared/constants/blocked-blog-slugs';
import consolidation from '@shared/constants/blog-consolidation.json';
import waves from '@shared/constants/blog-turnaround-waves.json';

const ROOT = resolve(__dirname, '../../..');
const LOCALE_PATTERN = ':locale(en|fr|de|es|it|ja|pt)';

// PRD Section 5.1 — Bucket 1 "DO NOT TOUCH" (41 rows).
const PROTECTED_WINNERS = [
  'topaz-labs-free-trial',
  'poster-size-dimensions-pixels',
  'animation-maker-for-minecraft',
  'best-app-for-unblurring-photos',
  'best-image-upscaler',
  'ai-frame-interpolation',
  'best-ai-photo-enhancer-reddit',
  'cartoon-to-realistic-ai',
  'best-ai-upscaler',
  'photoshop-upscale-image',
  'enhance-text-in-image',
  'text-image-enhancer',
  'tiktok-profile-picture-ideas',
  'how-to-clear-up-a-photo',
  'convert-video-to-hd-1080-p-online-free',
  'ai-photo-editor-for-free',
  'batch-photo-editor-online-free',
  'free-online-image-enlarger',
  'topaz-video-upscaler',
  'fixing-pixelated-photos',
  'image-to-line-art',
  'free-photo-restoration-app',
  'image-is-too-large',
  'pixelcut-ai-photo-editor',
  'combining-png-files',
  '4-k-video-upscaler',
  'how-to-change-the-resolution-of-a-video',
  'best-ai-photo-enhancer',
  'frame-rate-increaser',
  'unpixelate-image-free',
  'best-ai-image-enhancer',
  'convert-picture-to-outline',
  'noise-reduction-in-photos',
  'zoom-in-on-video',
  'improve-scan-quality',
  'lens-distortion-correction',
  'high-resolution-gif',
  'photo-restoration-program',
  'remove-blur-from-image',
  'old-photo-face-restoration',
  'ai-enhance-photo',
];
const LOCKED_SLUGS = ['best-high-resolution-image-format'];

interface IRedirect {
  source: string;
  destination: string;
  permanent?: boolean;
}

function loadNextRedirects(): IRedirect[] {
  const output = execFileSync(
    process.execPath,
    [
      'node_modules/tsx/dist/cli.mjs',
      '-e',
      "import('./next.config.js').then(async ({ default: config }) => process.stdout.write(JSON.stringify(await config.redirects())))",
    ],
    { cwd: ROOT, encoding: 'utf8' }
  );
  return JSON.parse(output) as IRedirect[];
}

const waveSlugs = [...Object.keys(waves.redirects), ...waves.noindex];

describe('blog turnaround waves file', () => {
  it('carries Wave 0-2: 58 redirects and 51 noindex slugs, sorted and unique', () => {
    expect(waves.source).toBe('docs/PRDs/seo/marketing-turnaround-2026-12-outrank-and-growth.md');
    expect(Object.keys(waves.redirects)).toHaveLength(58);
    expect(waves.noindex).toHaveLength(51);
    expect(Object.keys(waves.redirects)).toEqual([...Object.keys(waves.redirects)].sort());
    expect(waves.noindex).toEqual([...waves.noindex].sort());
    expect(new Set(waveSlugs).size).toBe(waveSlugs.length);
  });

  it('never touches protected winners, locked posts or 2026-11-21 consolidation slugs', () => {
    const untouchable = new Set([
      ...PROTECTED_WINNERS,
      ...LOCKED_SLUGS,
      ...Object.keys(consolidation.redirects),
      ...consolidation.noindex,
    ]);
    expect(PROTECTED_WINNERS).toHaveLength(41);
    expect(waveSlugs.filter(slug => untouchable.has(slug))).toEqual([]);
  });

  it('merges only into live, non-consolidated targets', () => {
    const consolidated = new Set([
      ...Object.keys(consolidation.redirects),
      ...consolidation.noindex,
      ...waveSlugs,
    ]);
    for (const target of new Set(Object.values(waves.redirects))) {
      expect(target.startsWith('/blog/') || target === '/tools/remove-bg').toBe(true);
      if (target.startsWith('/blog/')) {
        expect(consolidated.has(target.slice('/blog/'.length)), target).toBe(false);
      }
    }
  });
});

describe('blog turnaround waves redirects', () => {
  let redirects: IRedirect[];

  beforeAll(() => {
    redirects = loadNextRedirects();
  });

  it('registers every wave redirect as a plain and locale-prefixed 301', () => {
    for (const [slug, target] of Object.entries(waves.redirects)) {
      const plain = redirects.find(entry => entry.source === `/blog/${slug}`);
      const locale = redirects.find(entry => entry.source === `/${LOCALE_PATTERN}/blog/${slug}`);

      expect(plain, `missing plain redirect for ${slug}`).toMatchObject({
        destination: target,
        permanent: true,
      });
      expect(locale, `missing locale redirect for ${slug}`).toMatchObject({
        destination: target,
        permanent: true,
      });
    }
  });

  it('keeps the 2026-11-21 consolidation redirects and never chains', () => {
    for (const slug of Object.keys(consolidation.redirects)) {
      expect(redirects.some(entry => entry.source === `/blog/${slug}`)).toBe(true);
    }
    const sources = new Set(redirects.map(entry => entry.source));
    expect(Object.values(waves.redirects).filter(target => sources.has(target))).toEqual([]);
  });
});

describe('blog turnaround waves blocking and robots', () => {
  it('blocks every wave slug from sitemaps and lists', () => {
    for (const slug of waveSlugs) {
      expect(BLOCKED_BLOG_SLUGS, `missing blocked slug: ${slug}`).toContain(slug);
    }
  });

  it('noindexes Wave 0-2 noindex slugs and leaves protected winners indexable', () => {
    for (const slug of waves.noindex) expect(isNoindexBlogSlug(slug), slug).toBe(true);
    for (const slug of PROTECTED_WINNERS) expect(isNoindexBlogSlug(slug), slug).toBe(false);
  });
});
