/**
 * Quick Verdict regression guard.
 *
 * The verdict used to paste the post description back at the reader (its first
 * sentence when long enough), so the page repeated the hero copy word for word.
 * The block stays — the takeaway must be a short, distinct workflow answer.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getQuickVerdict } from '@lib/blog/blog-post-meta';

const DESCRIPTIONS = [
  'Learn the best techniques and tools for upscaling images while preserving sharpness, detail, and overall quality.',
  'Compare free AI image upscalers with no watermark in 2026. See which tools avoid signup friction and low-quality exports.',
  'Photo restoration services can bring old family photos back, but the results depend heavily on the scan quality you start with.',
];

describe('getQuickVerdict', () => {
  it('never repeats the post description as the verdict', () => {
    for (const description of DESCRIPTIONS) {
      const verdict = getQuickVerdict({ category: 'Tutorials', description });

      expect(verdict).not.toContain(description.trim());
      expect(verdict.length).toBeGreaterThan(40);
      expect(verdict.length).toBeLessThan(220);
    }
  });

  it('does not echo a long first sentence of the description', () => {
    const description = DESCRIPTIONS[0]!;
    const firstSentence = description.match(/^(.+?[.!?])(?:\s|$)/)![1];

    expect(getQuickVerdict({ category: 'Tutorials', description })).not.toBe(firstSentence);
  });

  it('returns a distinct workflow takeaway per category', () => {
    const reviews = getQuickVerdict({ category: 'Reviews', description: DESCRIPTIONS[1]! });
    const tips = getQuickVerdict({ category: 'Tips', description: DESCRIPTIONS[0]! });
    const tutorials = getQuickVerdict({ category: 'Tutorials', description: DESCRIPTIONS[2]! });

    expect(new Set([reviews, tips, tutorials]).size).toBe(3);
    expect(reviews.toLowerCase()).toContain('export');
    expect(tips.toLowerCase()).toContain('source file');
  });

  it('is wired into the blog template without the description echo', () => {
    const pageSource = fs.readFileSync(
      path.resolve(process.cwd(), 'app/[locale]/blog/[slug]/page.tsx'),
      'utf8'
    );

    expect(pageSource).toContain('getQuickVerdict');
    expect(pageSource).toContain("from '@lib/blog/blog-post-meta'");
    expect(pageSource).not.toContain('const firstSentence = trimmedDescription.match');
  });

  it('keeps the Quick Verdict block and its section header in the footer', () => {
    const footerSource = fs.readFileSync(
      path.resolve(process.cwd(), 'app/[locale]/blog/_components/BlogPostFooter.tsx'),
      'utf8'
    );

    expect(footerSource).toContain('BlogSectionHeader');
    expect(footerSource).toContain('Quick Verdict');
    expect(footerSource).toContain('{quickVerdict}');
  });
});
