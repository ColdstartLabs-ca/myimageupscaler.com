import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { updateBlogPostSchema } from '../../../shared/validation/blog.schema';

const require = createRequire(import.meta.url);
const {
  buildPatchPayload,
  buildRollbackPayload,
  createBuilders,
  parseCliArgs,
  PHOTOSHOP_JUMP_LINKS,
  REVISIONS,
  validateBackupArchive,
} = require('../../../scripts/seo/blog-refresh-midjourney-logo-photoshop.cjs');

const midjourney = 'how-to-upscale-midjourney-images-for-print';
const logo = 'how-to-upscale-a-logo-without-losing-quality';
const photoshop = 'photoshop-upscale-image';
const hash = (content: string) => createHash('sha256').update(content).digest('hex');
const jumpList = PHOTOSHOP_JUMP_LINKS.map(
  ({ to, heading }: { to: string; heading: string }) => `- [${heading}](#${to})`
).join('\n');
const headings = PHOTOSHOP_JUMP_LINKS.map(
  ({ heading }: { heading: string }) => `## ${heading}\n\nKeep this section intact.`
).join('\n\n');

function fixture(slug: string, getContent?: (body: string) => string) {
  const { before, after } = REVISIONS[slug];
  const prefix = slug === photoshop ? '## Quick answer\n\n' : '';
  const tail =
    slug === photoshop
      ? `\n\n${jumpList}\n\n${headings}`
      : '\n\n## Keep this section intact\n\n[Existing link](/existing)';
  const content = getContent?.(prefix + before.anchor + tail) ?? prefix + before.anchor + tail;
  const post = { slug, status: 'published', ...before.fields, content };
  const builders = createBuilders({
    [slug]: { before: { ...before, hash: hash(content) }, after },
  });
  return { post, builders, before, after, tail };
}

describe('reviewed blog refresh and rollback', () => {
  it.each([midjourney, logo, photoshop])('round-trips the exact fields and body for %s', slug => {
    const { post, builders, after, tail } = fixture(slug);
    const patch = builders.buildPatchPayload(post);
    expect(updateBlogPostSchema.parse(patch)).toEqual(patch);
    expect(patch.seo_title.length).toBeLessThanOrEqual(60);
    expect(patch.seo_description.length).toBeGreaterThanOrEqual(120);
    expect(patch.seo_description.length).toBeLessThanOrEqual(160);
    expect(patch.content.endsWith(tail)).toBe(true);
    expect(patch.content).toContain(after.anchor);
    const applied = { ...post, ...patch };
    expect(builders.buildPatchPayload(applied)).toEqual({});
    expect(builders.buildRollbackPayload(post)).toEqual({});
    const rollback = builders.buildRollbackPayload(applied);
    expect(updateBlogPostSchema.parse(rollback)).toEqual(rollback);
    expect({ ...applied, ...rollback }).toEqual(post);
    expect(builders.buildRollbackPayload({ ...applied, ...rollback })).toEqual({});
    expect(() => buildPatchPayload(post)).toThrow(/hash/);
    expect(() => buildRollbackPayload(applied)).toThrow(/hash/);
    expect(() =>
      builders.buildRollbackPayload({ ...applied, content: applied.content + '\nEdit' })
    ).toThrow(/hash/);
    expect(() => builders.buildPatchPayload({ ...post, title: 'An editorial change' })).toThrow(
      /title/
    );
    expect(() =>
      builders.buildPatchPayload({ ...post, seo_title: after.fields.seo_title })
    ).toThrow(/seo_title/);
    expect(() =>
      builders.buildRollbackPayload({ ...applied, seo_description: post.seo_description })
    ).toThrow(/seo_description/);
    expect(() => builders.buildPatchPayload({ ...post, status: 'draft' })).toThrow(/published/);
  });

  it.each([
    [midjourney, /midjourney.*(?:print|resolution)/i],
    [logo, /(?:png logo|logo.*without losing quality)/i],
  ])('aligns the rendered H1, Markdown heading and opening for %s', (slug, intent) => {
    const { post, builders } = fixture(slug as string);
    const patch = builders.buildPatchPayload(post);
    expect(patch.title).toMatch(intent);
    expect(patch.seo_title).toMatch(intent);
    expect(patch.content.split('\n\n')[0]).toBe(`# ${patch.title}`);
    expect(patch.content.split('\n\n')[1]).toMatch(intent);
  });

  it('adds the Photoshop comparison and browser CTA with all five links and headings intact', () => {
    const { post, builders } = fixture(photoshop);
    const patch = builders.buildPatchPayload(post);
    expect(patch).not.toHaveProperty('title');
    expect(patch.content).toContain('### Generative Upscale vs. Preserve Details 2.0');
    expect(patch.content).toContain('[MyImageUpscaler in your browser](/tools/ai-image-upscaler)');
    expect(PHOTOSHOP_JUMP_LINKS).toHaveLength(5);
    for (const { heading, to } of PHOTOSHOP_JUMP_LINKS) {
      expect(
        patch.content.split('\n').filter((line: string) => line === `## ${heading}`)
      ).toHaveLength(1);
      expect(patch.content.split(`](#${to})`)).toHaveLength(2);
    }
  });

  it('rejects unknown slugs and an ambiguous opening even with a matching hash', () => {
    const { post } = fixture(logo);
    expect(() => buildPatchPayload({ ...post, slug: 'constructor' })).toThrow(/slug/);
    const duplicate = fixture(logo, body => `${body}\n\n${REVISIONS[logo].before.anchor}`);
    expect(() => duplicate.builders.buildPatchPayload(duplicate.post)).toThrow(/anchor/);
  });

  it('rejects missing or ambiguous Photoshop fragment destinations with a matching hash', () => {
    for (const { heading, to } of PHOTOSHOP_JUMP_LINKS) {
      const missingLink = fixture(photoshop, body => body.replace(`](#${to})`, '](#wrong)'));
      const duplicateHeading = fixture(photoshop, body => body + `\n\n## ${heading}\n`);
      for (const { post, builders } of [missingLink, duplicateHeading]) {
        expect(() => builders.buildPatchPayload(post)).toThrow(/jump link/);
      }
    }
  });
});

describe('CLI preflight', () => {
  it('defaults to dry-run and accepts explicit dry-run rollback', () => {
    expect(parseCliArgs(['--slug', logo])).toMatchObject({ slug: logo, apply: false });
    expect(parseCliArgs(['--slug', logo, '--rollback', '--dry-run'])).toMatchObject({
      slug: logo,
      apply: false,
      rollback: true,
    });
    expect(() => parseCliArgs(['--slug', logo, '--unknown'])).toThrow();
  });

  it('requires backup and exact slug confirmation before apply mode', () => {
    expect(() => parseCliArgs(['--slug', logo, '--apply', '--confirm-slug', logo])).toThrow(
      /backup-verified/
    );
    expect(() =>
      parseCliArgs(['--slug', logo, '--apply', '--backup-verified', '/tmp/backup.schema.sql.gz'])
    ).toThrow(/confirm-slug/);
    expect(() =>
      parseCliArgs([
        '--slug',
        logo,
        '--apply',
        '--backup-verified',
        '/tmp/backup.schema.sql.gz',
        '--confirm-slug',
        photoshop,
      ])
    ).toThrow(/confirm-slug/);
  });

  it('accepts an existing intact schema gzip and refuses bad paths or files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'miu-blog-refresh-test-'));
    try {
      const archive = join(dir, 'backup.schema.sql.gz');
      const data = join(dir, 'backup.data.sql.gz');
      expect(() => validateBackupArchive(archive)).toThrow(/backup/);
      writeFileSync(archive, 'this is not gzip');
      expect(() => validateBackupArchive(archive)).toThrow(/backup/);
      const schema = gzipSync('-- PostgreSQL database dump\nCREATE TABLE example (id integer);\n');
      writeFileSync(archive, schema.subarray(0, -4));
      expect(() => validateBackupArchive(archive)).toThrow(/backup/);
      writeFileSync(archive, schema);
      writeFileSync(data, schema);
      expect(() => validateBackupArchive(data)).toThrow(/backup/);
      expect(() => validateBackupArchive(archive)).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
