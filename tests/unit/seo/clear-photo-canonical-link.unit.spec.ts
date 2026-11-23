import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { updateBlogPostSchema } from '@shared/validation/blog.schema';

const require = createRequire(import.meta.url);
const {
  buildClearPhotoCanonicalLinkPatch,
} = require('../../../scripts/seo/clear-photo-canonical-link.cjs');
const oldUrl = 'https://myimageupscaler.com/blog/why-are-my-photos-blurry';
const ownerUrl = 'https://myimageupscaler.com/blog/best-app-for-unblurring-photos';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const content = `# How to Clear Up a Photo\n\nKeep the existing free offer, instructions and [tool](https://myimageupscaler.com).\n\nRead our guide on [why your photos get blurry](${oldUrl}).\n\n![Original image](https://example.com/photo.webp)\n`;
const post = { slug: 'how-to-clear-up-a-photo', status: 'published', content };

describe('Clear-photo canonical body link repair', () => {
  it('returns a valid content-only PATCH replacing the single redirect with its existing owner', () => {
    const before = structuredClone(post);
    const patch = buildClearPhotoCanonicalLinkPatch(post, hash(content));
    expect(Object.keys(patch)).toEqual(['content']);
    expect(updateBlogPostSchema.safeParse(patch).success).toBe(true);
    expect(patch.content).toBe(content.replace(`](${oldUrl})`, `](${ownerUrl})`));
    expect(patch.content.replace(`](${ownerUrl})`, `](${oldUrl})`)).toBe(content);
    expect(post).toEqual(before);
  });

  it('refuses a changed review hash, an unreviewed slug, draft content and missing content', () => {
    expect(() => buildClearPhotoCanonicalLinkPatch(post, 'stale')).toThrow();
    expect(() =>
      buildClearPhotoCanonicalLinkPatch({ ...post, slug: 'topaz-labs-free-trial' }, hash(content))
    ).toThrow();
    expect(() =>
      buildClearPhotoCanonicalLinkPatch({ ...post, status: 'draft' }, hash(content))
    ).toThrow();
    expect(() =>
      buildClearPhotoCanonicalLinkPatch({ ...post, content: null }, hash(content))
    ).toThrow();
  });

  it('refuses absent, duplicated or already mixed source/destination links', () => {
    for (const candidate of [
      content.replace(`](${oldUrl})`, '](#other)'),
      content + `\n[duplicate](${oldUrl})`,
      content + `\n[already present](${ownerUrl})`,
    ]) {
      expect(() =>
        buildClearPhotoCanonicalLinkPatch({ ...post, content: candidate }, hash(candidate))
      ).toThrow();
    }
  });

  it('is idempotent, and still rejects the obsolete hash after repair', () => {
    const patch = buildClearPhotoCanonicalLinkPatch(post, hash(content));
    const after = { ...post, ...patch };
    expect(buildClearPhotoCanonicalLinkPatch(after, hash(patch.content))).toEqual({});
    expect(() => buildClearPhotoCanonicalLinkPatch(after, hash(content))).toThrow();
  });
});
