import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { updateBlogPostSchema } from '@shared/validation/blog.schema';
import { BLOCKED_BLOG_SLUGS } from '@shared/constants/blocked-blog-slugs';

const require = createRequire(import.meta.url);
const {
  buildResolutionPrintLinkPatch,
  SOURCE_SLUG,
  TARGET_PATH,
  INSERT_AFTER,
  LINK_SENTENCE,
} = require('../../../scripts/seo/resolution-print-internal-link.cjs');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const content = `# Resolution\n\nKeep the original introduction, image and [free offer](https://myimageupscaler.com).\n\n### Print\n\n${INSERT_AFTER}\n\n![Original image](https://example.com/unchanged.webp)\n\n## When Your Image Is Too Small\n\nKeep these options unchanged.`;
const post = { slug: SOURCE_SLUG, status: 'published', content };

describe('Resolution guide contextual print-owner link', () => {
  it('adds exactly one contextual owner link and preserves every existing character', () => {
    const before = structuredClone(post);
    const patch = buildResolutionPrintLinkPatch(post, hash(content));
    expect(Object.keys(patch)).toEqual(['content']);
    expect(updateBlogPostSchema.safeParse(patch).success).toBe(true);
    expect(patch.content).toBe(
      content.replace(INSERT_AFTER, `${INSERT_AFTER}\n\n${LINK_SENTENCE}`)
    );
    expect(patch.content.replace(`\n\n${LINK_SENTENCE}`, '')).toBe(content);
    expect(patch.content.split(TARGET_PATH)).toHaveLength(2);
    expect(post).toEqual(before);
  });

  it('refuses concurrent changes, other posts, drafts and missing content', () => {
    expect(() => buildResolutionPrintLinkPatch(post, 'stale')).toThrow();
    for (const change of [
      { slug: 'topaz-labs-free-trial' },
      { status: 'draft' },
      { content: null },
    ]) {
      expect(() => buildResolutionPrintLinkPatch({ ...post, ...change }, hash(content))).toThrow();
    }
  });

  it('rejects missing, ambiguous or already-linked unreviewed insertions', () => {
    for (const candidate of [
      content.replace(INSERT_AFTER, 'Unreviewed table'),
      content + INSERT_AFTER,
      content + `\n[Existing owner](${TARGET_PATH})`,
      content + LINK_SENTENCE,
    ]) {
      expect(() =>
        buildResolutionPrintLinkPatch({ ...post, content: candidate }, hash(candidate))
      ).toThrow();
    }
  });

  it('is idempotent for the exact repair but never accepts the old review hash', () => {
    const patch = buildResolutionPrintLinkPatch(post, hash(content));
    const after = { ...post, ...patch };
    expect(buildResolutionPrintLinkPatch(after, hash(patch.content))).toEqual({});
    expect(() => buildResolutionPrintLinkPatch(after, hash(content))).toThrow();
  });

  it('reopens exactly the existing source indexing row only after verified public exposure', () => {
    const backlog = readFileSync('docs/SEO/maintenance/gsc-request-indexing-backlog.md', 'utf8');
    const rows = backlog
      .split('\n')
      .filter(
        line =>
          /^- \[[ x]\] /.test(line) &&
          line.includes(`\`https://myimageupscaler.com/blog/${SOURCE_SLUG}\``)
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/^- \[ \]/);
    expect(rows[0]).toContain('2026-12-07T17:37:15.733Z');
    expect(rows[0]).toContain('8bde34a196dd57008bf26cc4a190e154e5789b073213fb56185dcf4e64212182');
    expect(rows[0]).toContain('2026-12-07T17:37:35.300Z');
    expect(rows[0]).toContain('not a manual request');
    expect(rows[0]).toContain('2026-12-10');
    expect(rows[0]).toContain('2026-12-25');
  });

  it('uses an existing unblocked KEEP source outside the protected turnaround winners', () => {
    const manifest = JSON.parse(
      readFileSync('docs/SEO/reports/2026-11-21-index-bloat-manifest.json', 'utf8')
    );
    expect(
      manifest.blog.find((row: { slug: string }) => row.slug === SOURCE_SLUG)?.disposition
    ).toBe('KEEP');
    expect(BLOCKED_BLOG_SLUGS.has(SOURCE_SLUG)).toBe(false);
    expect(BLOCKED_BLOG_SLUGS.has(TARGET_PATH.replace('/blog/', ''))).toBe(false);
    const prd = readFileSync(
      'docs/PRDs/seo/marketing-turnaround-2026-12-outrank-and-growth.md',
      'utf8'
    );
    const winners = prd.split('### 5.1')[1]?.split('### 5.2')[0];
    expect(winners).toBeTruthy();
    expect(winners).not.toContain(`\`${SOURCE_SLUG}\``);
  });
});
