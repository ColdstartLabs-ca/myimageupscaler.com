import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { updateBlogPostSchema } from '../../../shared/validation/blog.schema';

const require = createRequire(import.meta.url);
const helpers = () => require('../../../scripts/seo/blog-refresh-dalle-nowatermark.cjs');
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

const examples = [
  {
    slug: 'free-ai-upscaler-no-watermark',
    heading: '# Best Free AI Image Upscaler 2026: No Watermark',
    section: '## The 7 Best Free AI Upscalers Without Watermarks',
    seoTitle: 'Free AI Image Upscaler No Watermark: 2026 Test',
    title: 'Free AI Image Upscaler Without Watermark: 2026 Test',
  },
  {
    slug: 'how-to-upscale-dalle-images',
    heading: '# How to Upscale DALL-E Images Without Losing Quality',
    section: '## DALL-E 2 vs DALL-E 3: Upscaling Differences',
    seoTitle: 'Upscale ChatGPT and DALL-E Images to 4K Free [2026]',
    title: 'How to Upscale ChatGPT and DALL-E Images to 4K Free [2026]',
  },
];

function fixture(example: (typeof examples)[number]) {
  const { plans, createBuilders } = helpers();
  const plan = plans[example.slug];
  const tail = `\n\n${example.section}\n\nExisting copy.\n\n![Keep image](/image.webp)\n\n[Keep CTA](/)`;
  const content = `${example.heading}\n\n${plan.previous.opening}${tail}`;
  const { opening, ...fields } = plan.previous;
  return {
    opening,
    tail,
    post: { ...fields, slug: example.slug, status: 'published', content },
    plan,
    ...createBuilders(example.slug, { ...plan, expectedContentHash: sha(content) }),
  };
}

describe.each(examples)('$slug refresh and rollback', example => {
  it('edits only the four reviewed fields and preserves every other Markdown byte', () => {
    const { post, tail, plan, buildPatchPayload, buildRollbackPayload } = fixture(example);
    const patch = buildPatchPayload(post);
    expect(patch).toEqual({
      title: example.title,
      seo_title: example.seoTitle,
      seo_description: plan.next.seo_description,
      content: `${example.heading}\n\n${plan.next.opening}${tail}`,
    });
    expect(updateBlogPostSchema.parse(patch)).toEqual(patch);
    for (const field of [patch.title, patch.seo_title, patch.seo_description, plan.next.opening]) {
      expect(field).toMatch(/\bfree\b/i);
      expect(field).not.toMatch(/\b5 free credits\b/i);
      if (example.slug === 'how-to-upscale-dalle-images') {
        expect(field).toMatch(/ChatGPT/);
        expect(field).not.toMatch(/1024/);
      }
    }
    const updated = { ...post, ...patch };
    expect(buildPatchPayload(updated)).toEqual({});
    const rollback = buildRollbackPayload(updated);
    expect(updateBlogPostSchema.parse(rollback)).toEqual(rollback);
    expect({ ...updated, ...rollback }).toEqual(post);
    expect(sha(rollback.content)).toBe(sha(post.content));
    expect(buildRollbackPayload(post)).toEqual({});
  });

  it('refuses drift in either direction, including after only some fields changed', () => {
    const { post, buildPatchPayload, buildRollbackPayload } = fixture(example);
    const updated = { ...post, ...buildPatchPayload(post) };
    const invalidChanges = [
      { slug: 'topaz-labs-free-trial' },
      { slug: examples.find(other => other.slug !== example.slug)!.slug },
      { status: 'draft' },
      { title: 'Concurrent headline' },
      { seo_title: 'Concurrent title' },
      { seo_description: 'Concurrent meta' },
    ];
    for (const build of [buildPatchPayload, buildRollbackPayload]) {
      for (const state of [post, updated]) {
        for (const change of [
          ...invalidChanges,
          { content: state.content + '\nConcurrent edit' },
        ]) {
          expect(() => build({ ...state, ...change })).toThrow();
        }
      }
      const partial = { ...post, seo_title: updated.seo_title };
      expect(() => build(partial)).toThrow();
    }
  });

  it('requires one exact opening paragraph even when the content hash matches', () => {
    const { post, opening, plan } = fixture(example);
    const badBodies = [
      post.content.replace(opening, 'An unrelated opening.'),
      post.content + '\n\n' + opening,
      post.content.replace(opening, 'Other opening.\n\n' + opening),
      post.content.replace(opening, opening + ' Additional words in the same paragraph.'),
    ];
    for (const content of badBodies) {
      const { buildPatchPayload } = helpers().createBuilders(example.slug, {
        ...plan,
        expectedContentHash: sha(content),
      });
      expect(() => buildPatchPayload({ ...post, content })).toThrow(/opening/i);
    }
  });

  it('pins the fixture-independent production hash and rejects synthetic content', () => {
    const { post } = fixture(example);
    const { builders, plans } = helpers();
    expect(plans[example.slug].expectedContentHash).toBe(
      example.slug === 'free-ai-upscaler-no-watermark'
        ? '21004469e29f280fa03b1b6d7346652b24ec1b378bd214659ed9744c03ff11f1'
        : 'cb35af9357ca444bf9a35341fed62a57402e85c2663d778504c5d253f2e714e0'
    );
    expect(() => builders[example.slug].buildPatchPayload(post)).toThrow(/hash/i);
  });
});

describe('standalone CLI gates', () => {
  it('defaults to dry-run and refuses unsupported slugs and unknown options', () => {
    const { parseOptions } = helpers();
    const { slug } = examples[0];
    expect(parseOptions([slug])).toEqual({ slug, apply: false });
    expect(parseOptions([slug, '--dry-run'])).toEqual({ slug, apply: false });
    expect(() => parseOptions(['constructor'])).toThrow(/slug/i);
    expect(() => parseOptions(['topaz-labs-free-trial'])).toThrow(/slug/i);
    expect(() => parseOptions([slug, '--aply'])).toThrow();
    expect(() => parseOptions([slug, examples[1].slug])).toThrow(/slug/i);
  });

  it('requires matching confirmation and a readable, intact schema gzip', () => {
    const { verifyApplyGate } = helpers();
    const { slug } = examples[0];
    const dir = mkdtempSync(join(tmpdir(), 'blog-refresh-gate-'));
    try {
      const schema = join(dir, 'backup.schema.sql.gz');
      const data = join(dir, 'backup.data.sql.gz');
      writeFileSync(data, gzipSync('COPY posts FROM stdin;'));
      expect(() => verifyApplyGate(slug, undefined, schema)).toThrow(/confirm-slug/);
      expect(() => verifyApplyGate(slug, examples[1].slug, schema)).toThrow(/confirm-slug/);
      expect(() => verifyApplyGate(slug, slug, undefined)).toThrow(/backup-verified/);
      expect(() => verifyApplyGate(slug, slug, data)).toThrow(/schema/);
      expect(() => verifyApplyGate(slug, slug, schema)).toThrow(/schema/);
      writeFileSync(schema, 'not gzip');
      expect(() => verifyApplyGate(slug, slug, schema)).toThrow(/gzip/i);
      writeFileSync(schema, gzipSync('CREATE TABLE posts (id int);'));
      expect(() => verifyApplyGate(slug, slug, schema)).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
