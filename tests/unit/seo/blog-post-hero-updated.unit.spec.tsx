/**
 * Hero "Updated" date guard.
 *
 * A post edited minutes after publishing must not advertise two identical dates;
 * the update line only appears when the modification is at least one calendar
 * day newer than the published date.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

import { BlogPostHeroSection } from '@client/components/blog/BlogPostHeroSection';

vi.mock('@client/components/blog/BlogGuideNav', () => ({
  BlogGuideNav: () => null,
}));

const renderHero = (props: { publishedDate: string; updatedDate?: string }) =>
  render(
    <BlogPostHeroSection
      title="How to Upscale Images Without Losing Quality"
      description="A guide to upscaling"
      category="Guides"
      readingTime="5 min read"
      publishedDate={props.publishedDate}
      updatedDate={props.updatedDate}
      tryLabel="Try Free Now"
      pricingLabel="View Pricing"
      tableOfContents={[]}
    />
  );

describe('blog post hero updated date', () => {
  test('shows Updated when the post was modified at least a calendar day later', () => {
    renderHero({ publishedDate: 'Nov 28, 2026', updatedDate: 'Nov 29, 2026' });

    expect(screen.getByText(/Updated Nov 29, 2026/)).toBeVisible();
    expect(screen.getAllByText('Nov 28, 2026')).toHaveLength(1);
  });

  test('never duplicates the published date on an untouched post', () => {
    renderHero({ publishedDate: 'Nov 28, 2026', updatedDate: 'Nov 28, 2026' });

    expect(screen.queryByText(/Updated/)).toBeNull();
    expect(screen.getAllByText('Nov 28, 2026')).toHaveLength(1);
  });

  test('shows no Updated line when no modified date is passed', () => {
    renderHero({ publishedDate: 'Nov 28, 2026' });

    expect(screen.queryByText(/Updated/)).toBeNull();
  });

  test('ignores a modified date that cannot be parsed', () => {
    renderHero({ publishedDate: 'Nov 28, 2026', updatedDate: 'not a date' });

    expect(screen.queryByText(/Updated/)).toBeNull();
  });
});
