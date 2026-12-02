import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import remarkGfm from 'remark-gfm';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const script = 'scripts/seo/flagship-benchmark-builder.cjs';
const slug = 'best-free-ai-image-upscaler-2026-tested-compared';
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const date = '2026-11-29';
// A one-pixel PNG used only as a temporary file fixture.
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2iUAAAAASUVORK5CYII=',
  'base64'
);
let dir: string | undefined;

interface ICapture {
  toolId: string;
  tool: string;
  scale: string;
  date: string;
  planTier: string;
  browser: string;
  cropFile: string;
  originalFile: string;
  run2Sec: number;
  freeLimit: Record<string, string>;
  watermark: string;
  observation: string;
}

interface IRow {
  id: string;
  source: { path: string; sha256: string };
  cropRegion: { x: number; y: number; width: number; height: number };
  captures: ICapture[];
}

interface IManifest {
  captureBaseUrl: string;
  rows: IRow[];
}

type Mutation = [string, (manifest: IManifest, row: IRow, capture: ICapture) => unknown];

function postFixture(kit: { SURVEY_NOTE: string; INSERT_BEFORE: string; CONCLUSION_NOTE: string }) {
  return {
    slug,
    title: 'Keep this title',
    content:
      `Before

${kit.SURVEY_NOTE}

## Short answer
Keep this answer

` +
      `## Head-to-Head: Top 4 Compared
Existing tier table

${kit.INSERT_BEFORE}
Keep this CTA

` +
      `## Conclusion
${kit.CONCLUSION_NOTE}

## Frequently Asked Questions
Keep this FAQ
`,
  };
}

function helpers() {
  expect(fs.existsSync(script), 'missing flagship benchmark builder').toBe(true);
  return require('../../../' + script);
}

function fixture() {
  const kit = helpers();
  const root = fs.mkdtempSync(path.join(tmpdir(), 'flagship-bench-'));
  dir = root;
  fs.mkdirSync(path.join(root, date));
  const manifest: IManifest = kit.starterManifest();
  manifest.captureBaseUrl = 'https://assets.myimageupscaler.com/bench/flagship/';
  for (const row of manifest.rows) {
    row.source = { path: row.id + '.png', sha256: sha(png) };
    fs.writeFileSync(path.join(root, row.source.path), png);
    row.cropRegion = { x: 0, y: 0, width: 1, height: 1 };
    for (const capture of row.captures) {
      const name = `bench-${date}-${row.id}-${capture.toolId}`;
      Object.assign(capture, {
        scale: '4x',
        date,
        planTier: 'Test tier',
        browser: 'Test browser',
        cropFile: name + '-crop.png',
        originalFile: name + '-original.png',
        run1Sec: 2.1,
        run2Sec: 3.2,
        freeLimit: { signupWall: 'Account required | observed' },
        watermark: 'n',
        observation: 'Edges stayed visible',
      });
      for (const file of [capture.cropFile, capture.originalFile]) {
        fs.writeFileSync(path.join(root, date, file), png);
      }
    }
  }
  return { kit, manifest, root };
}

afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('flagship five-image benchmark builder', () => {
  it('renders all 35 observed cells and links real files from the ItemList', async () => {
    const { kit, manifest, root } = fixture();
    const { markdown, jsonLd } = await kit.renderFlagshipBenchmark(manifest, root);
    expect(markdown).toContain(
      '| Input image | MyImageUpscaler | Upscale.media | Upscayl | Krea | Pixelcut | Bigjpg | Adobe Firefly |'
    );
    expect(markdown.match(/time \(s\): 2.1 \/ 3.2/g)).toHaveLength(35);
    expect(markdown).toContain('signup wall: Account required \\| observed');
    expect(markdown.match(/watermark: n/g)).toHaveLength(35);
    expect(markdown).toContain('300-DPI print');
    expect(jsonLd['@type']).toBe('ItemList');
    expect(jsonLd.itemListElement).toHaveLength(35);
    expect(jsonLd.itemListElement[0].item).toMatchObject({
      contentUrl: expect.stringContaining(
        `${date}/bench-${date}-portrait-myimageupscaler-crop.png`
      ),
      description: 'Edges stayed visible',
    });
    expect(JSON.stringify(jsonLd)).not.toMatch(/ratingValue|price|TO CAPTURE/);
  });

  it.each<Mutation>([
    ['missing row', m => m.rows.pop()],
    ['duplicate row', m => (m.rows[1] = m.rows[0])],
    ['missing tool', (_m, r) => r.captures.pop()],
    ['duplicate tool', (_m, r) => (r.captures[1] = r.captures[0])],
    ['mismatched scale', (_m, _r, c) => (c.scale = '2x')],
    ['impossible UTC date', (_m, _r, c) => (c.date = '2026-02-30')],
    ['placeholder', (_m, _r, c) => (c.planTier = 'details TO CAPTURE')],
    ['browser', (_m, _r, c) => (c.browser = '')],
    ['tool name', (_m, _r, c) => (c.tool = 'Another tool')],
    ['timing', (_m, _r, c) => (c.run2Sec = -1)],
    ['watermark', (_m, _r, c) => (c.watermark = 'unknown')],
    ['free limit', (_m, _r, c) => (c.freeLimit = { guess: 'unknown' })],
    ['rating basis', (_m, _r, c) => (c.observation = '')],
    ['source hash', (_m, r) => (r.source.sha256 = '0'.repeat(64))],
    ['invalid source hash', (_m, r) => (r.source.sha256 = 'g'.repeat(64))],
    ['source path', (_m, r) => (r.source.path = '/etc/hosts')],
    ['capture filename', (_m, _r, c) => (c.cropFile = 'wrong.png')],
    ['crop bounds', (_m, r) => (r.cropRegion.x = 1)],
    ['crop dimensions', (_m, r) => (r.cropRegion.width = 2)],
    [
      'unsafe image URL',
      m => (m.captureBaseUrl = 'https://assets.myimageupscaler.com@other.test/'),
    ],
  ])('refuses %s before rendering either artifact', async (_name, alter) => {
    const { kit, manifest, root } = fixture();
    const row = manifest.rows[0];
    alter(manifest, row, row.captures[0]);
    await expect(kit.renderFlagshipBenchmark(manifest, root)).rejects.toThrow();
  });

  it('requires both PNGs on disk inside the matching date folder', async () => {
    const { kit, manifest, root } = fixture();
    const capture = manifest.rows[0].captures[0];
    const original = path.join(root, date, capture.originalFile);
    fs.renameSync(original, path.join(root, capture.originalFile));
    await expect(kit.renderFlagshipBenchmark(manifest, root)).rejects.toThrow(/original\.png/);
    fs.writeFileSync(original, 'not an image');
    await expect(kit.renderFlagshipBenchmark(manifest, root)).rejects.toThrow(/PNG/);
    fs.writeFileSync(original, png);
    fs.unlinkSync(path.join(root, date, capture.cropFile));
    await expect(kit.renderFlagshipBenchmark(manifest, root)).rejects.toThrow(/crop\.png/);
  });

  it('rejects a crop with matching dimensions taken from different pixels', async () => {
    const { kit, manifest, root } = fixture();
    const capture = manifest.rows[0].captures[0];
    const sharp = require('sharp');
    await sharp({
      create: { width: 1, height: 1, channels: 4, background: '#f00' },
    })
      .png()
      .toFile(path.join(root, date, capture.cropFile));
    await expect(kit.renderFlagshipBenchmark(manifest, root)).rejects.toThrow(/pixels/);
  });

  it('patches only the guarded body and restores its exact prior bytes', async () => {
    const { kit, manifest, root } = fixture();
    const post = postFixture(kit);
    const { content } = post;
    const build = (value = post, hash = sha(value.content)) =>
      kit.buildFlagshipBenchmarkPatch(value, hash, manifest, root);
    const patch = await build();
    expect(Object.keys(patch)).toEqual(['content']);
    expect(patch.content).toContain('Existing tier table');
    expect(patch.content).toContain('Keep this CTA');
    expect(patch.content).toContain('Keep this FAQ');
    expect(patch.content).not.toContain(kit.SURVEY_NOTE);
    expect(patch.content).not.toContain(kit.CONCLUSION_NOTE);
    expect(patch.content.indexOf(kit.SECTION)).toBeLessThan(
      patch.content.indexOf(kit.INSERT_BEFORE)
    );
    expect(kit.buildFlagshipBenchmarkRollback({ ...post, ...patch }, content)).toEqual({ content });
    await expect(build({ ...post, slug: 'another-post' })).rejects.toThrow(/slug/);
    await expect(build(post, '')).rejects.toThrow(/hash/);
    await expect(
      build({ ...post, content: content + 'concurrent edit' }, sha(content))
    ).rejects.toThrow(/changed/);
    await expect(build({ ...post, ...patch })).rejects.toThrow(/already/);
    await expect(
      build({ ...post, content: content.replace(kit.INSERT_BEFORE, '') })
    ).rejects.toThrow(/anchor/);
    await expect(build({ ...post, content: content + kit.INSERT_BEFORE + '\n' })).rejects.toThrow(
      /anchor/
    );
    expect(() =>
      kit.buildFlagshipBenchmarkRollback({ ...post, content: patch.content + 'new edit' }, content)
    ).toThrow(/changed/);
  });

  it('initializes a no-overwrite manifest and defaults to dry run without network credentials', async () => {
    const { kit, root } = fixture();
    const output = path.join(root, 'new');
    const init = () =>
      spawnSync(process.execPath, [script, '--init-manifest', output], {
        encoding: 'utf8',
      });
    const result = init();
    expect(result.status, result.stderr).toBe(0);
    const manifestPath = path.join(output, 'manifest.json');
    const template = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(template.rows).toHaveLength(5);
    expect(template.rows.every((row: { captures: unknown[] }) => row.captures.length === 7)).toBe(
      true
    );
    await expect(kit.renderFlagshipBenchmark(template, output)).rejects.toThrow(/TO CAPTURE/);
    expect(init().status).toBe(1);
    expect(kit.parseArgs(['--manifest', manifestPath]).mode).toBe('dry-run');
    const dry = spawnSync(process.execPath, [script, '--manifest', manifestPath], {
      encoding: 'utf8',
    });
    expect(dry.status).toBe(1);
    expect(dry.stderr).toContain('TO CAPTURE');
  });
  it('escapes observed text in Markdown and preserves it in standalone JSON-LD', async () => {
    const { kit, manifest, root } = fixture();
    const post = postFixture(kit);
    const note = '</script><script>alert(1)</script> | [link](https://example.test)';
    manifest.rows[0].captures[0].observation = note;
    const { content } = await kit.buildFlagshipBenchmarkPatch(
      post,
      sha(post.content),
      manifest,
      root
    );
    expect(content).not.toContain('<script');
    expect(content).toContain('&#60;/script&#62;');
    const { jsonLd } = await kit.renderFlagshipBenchmark(manifest, root);
    expect(JSON.parse(JSON.stringify(jsonLd)).itemListElement[0].item.description).toBe(note);
  });

  it('renders the five rows through the blog Markdown pipeline', async () => {
    const { kit, manifest, root } = fixture();
    const post = postFixture(kit);
    const { content } = await kit.buildFlagshipBenchmarkPatch(
      post,
      sha(post.content),
      manifest,
      root
    );
    const html = renderToStaticMarkup(
      createElement(Markdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeRaw] }, content)
    );
    const document = new DOMParser().parseFromString(html, 'text/html');
    const rows = Array.from(document.querySelectorAll('tbody tr'));
    expect(rows).toHaveLength(5);
    expect(rows.every(row => row.children.length === 8)).toBe(true);
    expect(rows[0].children[1].textContent).toContain('Account required | observed');
    expect(rows[0].children[1].querySelector('img')?.getAttribute('alt')).toContain('100% crop');
    expect(document.querySelector('script[type="application/ld+json"]')).toBeNull();
  });

  it('guards the write mode through argument and backup validation helpers', () => {
    const { kit, root } = fixture();
    const schema = path.join(root, 'test.schema.sql.gz');
    const data = path.join(root, 'test.data.sql.gz');
    const args = ['--apply', '--manifest', 'manifest.json'];
    const slugArgs = [...args, '--confirm-slug', slug];
    const backupArgs = [...slugArgs, '--backup-verified', schema];
    expect(() => kit.parseArgs(['--apply'])).toThrow(/manifest/);
    expect(() => kit.parseArgs([...args, '--confirm-slug', 'other'])).toThrow(/confirm-slug/);
    expect(() => kit.parseArgs(slugArgs)).toThrow(/backup-verified/);
    expect(() => kit.parseArgs(backupArgs)).toThrow(/expected-content-hash/);
    expect(() => kit.verifyBackup(path.join(root, 'schema.txt'))).toThrow(/schema.sql.gz/);
    expect(() => kit.verifyBackup(schema)).toThrow(/missing/);
    fs.writeFileSync(schema, gzipSync('-- test schema'));
    expect(() => kit.verifyBackup(schema)).toThrow(/test.data.sql.gz/);
    fs.writeFileSync(data, 'corrupt');
    expect(() => kit.verifyBackup(schema)).toThrow(/gzip verification/);
    fs.writeFileSync(data, gzipSync('-- test data'));
    expect(() => kit.verifyBackup(schema)).not.toThrow();
  });

  it('uses GET only for the default dry run and emits the reviewed hash, patch and rollback', async () => {
    const { kit, manifest, root } = fixture();
    const post = postFixture(kit);
    const file = path.join(root, 'manifest.json');
    fs.writeFileSync(file, JSON.stringify(manifest));
    vi.stubEnv('BLOG_API_KEY', 'test-key');
    const fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, data: post }),
    });
    vi.stubGlobal('fetch', fetch);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await kit.main(['--manifest', file]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      'https://myimageupscaler.com/api/blog/posts/' + slug,
      expect.objectContaining({ method: 'GET', body: undefined, redirect: 'error' })
    );
    expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
      slug,
      expectedContentHash: sha(post.content),
      patch: { content: expect.stringContaining(kit.SECTION) },
      rollback: { content: post.content },
      jsonLd: { '@type': 'ItemList', itemListElement: expect.any(Array) },
    });
    expect(fs.existsSync(path.join(root, 'flagship-rollback.json'))).toBe(false);
  });
});
