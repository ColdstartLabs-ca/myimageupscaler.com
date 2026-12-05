/**
 * Duplicate FAQ guard for the blog post template.
 *
 * The template used to render the body's own FAQ section *and* a generated
 * fallback FAQ section plus its FAQPage JSON-LD. Google requires FAQPage JSON-LD
 * to represent Q&As that are visibly rendered, and no page may show two FAQ
 * sections, so a body FAQ heading must suppress the fallback entirely.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildBlogFaqTemplate, hasFaqSection } from '@lib/blog/blog-faq';

const POST = {
  title: 'How to Upscale Images Without Losing Quality',
  description:
    'Learn the best techniques and tools for upscaling images while preserving sharpness, detail, and overall quality.',
  category: 'Tutorials',
  tags: ['image upscaling', 'AI enhancement', 'photo quality'],
};

const BODY_WITH_FAQ = `# Post

## Introduction

Some intro copy.

## Frequently Asked Questions

### Can AI really improve image quality?

Yes. Modern AI tools reconstruct fine detail and reduce noise.

## Conclusion

Done.
`;

const BODY_WITH_FAQ_HEADING_ONLY = `# Post

## FAQ

Just prose with no extractable question.

## Conclusion

Done.
`;

const BODY_WITHOUT_FAQ = `# Post

## Introduction

Have questions? Read the conclusion.

## Conclusion

Done.
`;

describe('hasFaqSection', () => {
  it('detects a "Frequently Asked Questions" heading', () => {
    expect(hasFaqSection(BODY_WITH_FAQ)).toBe(true);
  });

  it('detects an exact "## FAQ" heading', () => {
    expect(hasFaqSection(BODY_WITH_FAQ_HEADING_ONLY)).toBe(true);
  });

  it('detects the German "Häufig gestellte Fragen" heading', () => {
    expect(hasFaqSection('## Häufig gestellte Fragen\n\n### Wie geht das?\n\nSo.\n')).toBe(true);
  });

  it('returns false when only prose mentions questions', () => {
    expect(hasFaqSection(BODY_WITHOUT_FAQ)).toBe(false);
    expect(hasFaqSection('')).toBe(false);
  });
});

describe('buildBlogFaqTemplate', () => {
  it('suppresses the fallback FAQ when the body already has a FAQ section', () => {
    const result = buildBlogFaqTemplate({ ...POST, content: BODY_WITH_FAQ });

    expect(result.renderFallbackSection).toBe(false);
    expect(result.fallbackItems).toEqual([]);
    expect(result.jsonLd).not.toBeNull();
    expect(result.jsonLd?.['@type']).toBe('FAQPage');
  });

  it('does not emit an empty FAQPage when a FAQ heading has no extractable Q&A', () => {
    const result = buildBlogFaqTemplate({ ...POST, content: BODY_WITH_FAQ_HEADING_ONLY });

    expect(result.renderFallbackSection).toBe(false);
    expect(result.jsonLd).toBeNull();
  });

  it('keeps the fallback FAQ for posts with no FAQ section in markdown', () => {
    const result = buildBlogFaqTemplate({ ...POST, content: BODY_WITHOUT_FAQ });

    expect(result.renderFallbackSection).toBe(true);
    expect(result.fallbackItems).toHaveLength(3);
    expect(result.jsonLd?.['@type']).toBe('FAQPage');
    expect(result.jsonLd?.mainEntity).toHaveLength(3);
  });

  it('keeps the body FAQ questions when both formats are present', () => {
    const result = buildBlogFaqTemplate({ ...POST, content: BODY_WITH_FAQ });
    const entities = result.jsonLd?.mainEntity as Array<{ name: string }>;

    expect(entities).toHaveLength(1);
    expect(entities[0]!.name).toBe('Can AI really improve image quality?');
  });

  it('renders the fallback FAQ section only for posts without a body FAQ', () => {
    const pageSource = fs.readFileSync(
      path.resolve(process.cwd(), 'app/[locale]/blog/[slug]/page.tsx'),
      'utf8'
    );

    expect(pageSource).toContain('buildBlogFaqTemplate');
    expect(pageSource).toContain('renderFallbackSection');
    expect(pageSource).not.toContain('extractedFaqJsonLd ? []');
  });
});
