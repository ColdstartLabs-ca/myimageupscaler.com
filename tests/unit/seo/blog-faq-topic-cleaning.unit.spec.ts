/**
 * Regression guard for `cleanTopicFromTitle` in the fallback blog FAQ.
 *
 * A 2026-11 audit found comparison titles rendered as
 *   "How do I choose the right free photo restoration services online [] —?"
 * because bracketed years and em/en dashes survived the cleanup. The fallback FAQ
 * must never leak markdown asides or dangling punctuation into a visible question.
 */

import { describe, expect, it } from 'vitest';
import { buildFallbackBlogFaq } from '@lib/blog/blog-faq';

const BASE_POST = {
  description:
    'Compare photo restoration services by output quality, turnaround time, watermark policy, and price before you upload a family photo.',
  category: 'Reviews',
  tags: ['photo restoration', 'old photos'],
};

const questionFor = (title: string): string =>
  buildFallbackBlogFaq({ ...BASE_POST, title })[0]!.question;

const DANGLING = /[[\]()—–|]|\s-\s|\s[-–—:|]$/;

describe('fallback FAQ topic cleanup', () => {
  it('strips a bracketed year and em dash from a tested/compared title', () => {
    const question = questionFor('Best Free Photo Restoration Services Online [2026] — Tested');

    expect(question).toBe('How do I choose the right free photo restoration services online?');
    expect(question).not.toContain('[]');
    expect(question).not.toContain('—');
  });

  it('strips a parenthesized year and en dash', () => {
    const question = questionFor(
      'Photo Restoration Services for Old Family Photos (2026) – Tested'
    );

    expect(question).toBe(
      'What should I know about photo restoration services for old family photos?'
    );
    expect(question).not.toContain('(2026)');
    expect(question).not.toContain('–');
  });

  it('strips empty brackets and dangling separators', () => {
    const question = questionFor('Best Photo Restoration Services Online [] -');

    expect(question).toBe('How do I choose the right photo restoration services online?');
    expect(question).not.toMatch(DANGLING);
  });

  it('keeps em dash titles readable when no year is present', () => {
    const question = questionFor('Best Free AI Photo Restoration Online — Tested');

    expect(question).toBe('How do I choose the right free AI photo restoration online?');
    expect(question).not.toContain('—');
  });

  it('never emits markdown asides in the generated questions', () => {
    const faqs = buildFallbackBlogFaq({
      ...BASE_POST,
      title: 'Best Free Photo Restoration Services Online [2026] — Tested',
    });

    for (const faq of faqs) {
      expect(faq.question).not.toMatch(DANGLING);
      expect(faq.question).not.toContain('[2026]');
    }
  });
});
