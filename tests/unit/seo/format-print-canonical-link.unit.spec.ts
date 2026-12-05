import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { updateBlogPostSchema } from '@shared/validation/blog.schema';

const require = createRequire(import.meta.url);
const {
  buildFormatPrintCanonicalLinkPatch,
  OLD_SENTENCE,
  OWNER_SENTENCE,
} = require('../../../scripts/seo/format-print-canonical-link.cjs');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const content = `# Image formats\n\nKeep the existing free offer and [tool](https://myimageupscaler.com/tools).\n\nFor print preparation, retain the highest-quality master and create a delivery copy only after editing and scaling are complete. ${OLD_SENTENCE}\n\n![Original image](https://example.com/photo.webp)\n`;
const post = { slug: 'best-high-resolution-image-format', status: 'published', content };

describe('Format guide canonical print-support link', () => {
  it('replaces only the retired print-guide sentence with the existing canonical workflow', () => {
    const before = structuredClone(post);
    const patch = buildFormatPrintCanonicalLinkPatch(post, hash(content));
    expect(Object.keys(patch)).toEqual(['content']);
    expect(updateBlogPostSchema.safeParse(patch).success).toBe(true);
    expect(patch.content).toBe(content.replace(OLD_SENTENCE, OWNER_SENTENCE));
    expect(patch.content.replace(OWNER_SENTENCE, OLD_SENTENCE)).toBe(content);
    expect(patch.content).toContain(
      '[300 DPI print preparation guide](https://myimageupscaler.com/blog/upscale-image-for-print-300-dpi-guide)'
    );
    expect(patch.content).not.toContain('/blog/best-file-type-for-printing-photos');
    expect(post).toEqual(before);
  });

  it('refuses concurrent changes, unreviewed posts, drafts and absent bodies', () => {
    expect(() => buildFormatPrintCanonicalLinkPatch(post, 'stale')).toThrow();
    for (const changes of [
      { slug: 'topaz-labs-free-trial' },
      { status: 'draft' },
      { content: null },
    ]) {
      expect(() =>
        buildFormatPrintCanonicalLinkPatch({ ...post, ...changes }, hash(content))
      ).toThrow();
    }
  });

  it('refuses missing, duplicated, mixed and pre-existing destination links', () => {
    for (const candidate of [
      content.replace(OLD_SENTENCE, 'Unreviewed prose.'),
      content + OLD_SENTENCE,
      content + OWNER_SENTENCE,
      content +
        '\n[Already linked](https://myimageupscaler.com/blog/upscale-image-for-print-300-dpi-guide)',
    ]) {
      expect(() =>
        buildFormatPrintCanonicalLinkPatch({ ...post, content: candidate }, hash(candidate))
      ).toThrow();
    }
  });

  it('is idempotent while continuing to reject the obsolete review hash', () => {
    const patch = buildFormatPrintCanonicalLinkPatch(post, hash(content));
    const after = { ...post, ...patch };
    expect(buildFormatPrintCanonicalLinkPatch(after, hash(patch.content))).toEqual({});
    expect(() => buildFormatPrintCanonicalLinkPatch(after, hash(content))).toThrow();
  });
});
