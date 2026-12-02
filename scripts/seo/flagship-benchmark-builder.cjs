'use strict';

// Use Node 20+. Initialize a manifest, then keep each run's PNGs under its UTC date
// in the manifest folder (or --capture-dir). Record a shared crop rectangle in
// output pixels at 100% zoom. Time upload/open start to download/export ready,
// including both attempts. Use "N/A (desktop)" as the browser for a local app.
// Name each pair bench-YYYY-MM-DD-<row-id>-<tool-id>-crop.png / -original.png.
// Export the full result as PNG and crop its unchanged pixels from the manifest rectangle.
// Publish the same date tree on the assets host before applying.
// Dry-run JSON includes standalone JSON-LD. The blog Markdown renderer escapes
// inline JSON-LD script contents, so schema integration requires a blog template change.
// Dry run: node --env-file=<env> scripts/seo/flagship-benchmark-builder.cjs --manifest <manifest>
// After verdict sign-off and a fresh, listed, verified backup, use --apply with
// --expected-content-hash from the reviewed dry run, --backup-verified and --confirm-slug.

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs: parseNodeArgs } = require('node:util');
const sharp = require('sharp');

const SLUG = 'best-free-ai-image-upscaler-2026-tested-compared';
const API = 'https://myimageupscaler.com/api/blog/posts/' + SLUG;
const TODO = 'TO CAPTURE';
const SECTION = '## Five-image upscaler benchmark';
const INSERT_BEFORE = '## When You Need More Than Upscaling';
const SURVEY_NOTE =
  '**What this page is not:** a controlled quality benchmark. We are not publishing per-tool output scores here, because we do not currently have a reproducible test — same source files, same settings, same crops, dated and repeatable — that would justify one. Where you see a quality judgement below, treat it as an editorial impression, not a measurement.';
const CONCLUSION_NOTE =
  'Disclosure: we publish this page and our tool is on the list. We have not published a reproducible quality benchmark, so this page compares published limits, not output quality.';
const SURVEY_UPDATE =
  'The five-image benchmark below records captured results for seven tools. The vendor-tier survey covers twelve tools, and its quality judgments are editorial impressions.';
const CONCLUSION_UPDATE =
  'Disclosure: we publish this page and our tool is on the list. The five-image benchmark documents how seven tools performed on the selected inputs.';
const ROWS = [
  ['portrait', 'Portrait'],
  ['blurry-text-logo', 'Blurry text / logo'],
  ['anime-line-art', 'Anime / line art'],
  ['product-shot', 'Product shot'],
  ['300-dpi-print', '300-DPI print'],
];
const TOOLS = [
  ['myimageupscaler', 'MyImageUpscaler'],
  ['upscale-media', 'Upscale.media'],
  ['upscayl', 'Upscayl'],
  ['krea', 'Krea'],
  ['pixelcut', 'Pixelcut'],
  ['bigjpg', 'Bigjpg'],
  ['adobe-firefly', 'Adobe Firefly'],
];
const LIMITS = {
  maxSize: 'max size',
  dailyCap: 'daily cap',
  signupWall: 'signup wall',
  paywall: 'paywall',
};
const HASH = /^[a-f0-9]{64}$/;
const sha = value => createHash('sha256').update(value).digest('hex');

function starterManifest() {
  return {
    captureBaseUrl: TODO,
    rows: ROWS.map(([id, label]) => ({
      id,
      label,
      source: { path: TODO, sha256: TODO },
      cropRegion: { x: TODO, y: TODO, width: TODO, height: TODO },
      captures: TOOLS.map(([toolId, tool]) => ({
        toolId,
        tool,
        scale: TODO,
        date: TODO,
        planTier: TODO,
        browser: TODO,
        cropFile: TODO,
        originalFile: TODO,
        run1Sec: TODO,
        run2Sec: TODO,
        freeLimit: { maxSize: TODO },
        watermark: TODO,
        observation: TODO,
      })),
    })),
  };
}

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function singleLine(value) {
  return (
    typeof value === 'string' && value.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function ordered(values, key, expected) {
  invariant(
    Array.isArray(values) && values.length === expected.length,
    `expected exactly ${expected.length} ${key} entries`
  );
  return expected.map(([id]) => {
    const matches = values.filter(value => value?.[key] === id);
    invariant(matches.length === 1, `expected one ${key} entry for ${id}`);
    return matches[0];
  });
}

function readCaptureFile(root, relative) {
  invariant(singleLine(relative) && !path.isAbsolute(relative), 'relative capture path required');
  const candidate = path.resolve(root, relative);
  invariant(candidate.startsWith(root + path.sep), `capture path escapes the folder: ${relative}`);
  let actual;
  try {
    actual = fs.realpathSync(candidate);
  } catch {
    throw new Error(`missing capture file: ${relative}`);
  }
  invariant(
    actual === candidate && fs.statSync(actual).isFile(),
    `capture must be a regular file at its recorded path: ${relative}`
  );
  return { actual, bytes: fs.readFileSync(actual) };
}

function pngSize(bytes, file) {
  invariant(
    bytes.length >= 45 &&
      bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      bytes.readUInt32BE(8) === 13 &&
      bytes.toString('ascii', 12, 16) === 'IHDR' &&
      bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082' &&
      bytes.readUInt32BE(16) > 0 &&
      bytes.readUInt32BE(20) > 0,
    `invalid PNG: ${file}`
  );
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

async function validateFlagshipBenchmarkManifest(manifest, captureDir) {
  invariant(
    !/TO\s+CAPTURE/i.test(JSON.stringify(manifest)),
    'replace every TO CAPTURE placeholder'
  );
  const base = manifest?.captureBaseUrl;
  invariant(
    typeof base === 'string' &&
      /^https:\/\/assets\.myimageupscaler\.com\/(?:[a-zA-Z0-9_-]+\/)+$/.test(base),
    'captureBaseUrl must be an HTTPS folder on assets.myimageupscaler.com'
  );
  const rows = ordered(manifest.rows, 'id', ROWS);
  const root = fs.realpathSync(captureDir);
  const sources = new Set();
  const validated = [];
  for (const [rowIndex, row] of rows.entries()) {
    invariant(row.label === ROWS[rowIndex][1], `unexpected row label for ${row.id}`);
    const source = readCaptureFile(root, row.source?.path);
    invariant(!sources.has(source.actual), `source reused across rows: ${row.source.path}`);
    sources.add(source.actual);
    invariant(
      HASH.test(row.source.sha256) &&
        source.bytes.length > 0 &&
        sha(source.bytes) === row.source.sha256,
      `source SHA256 does not match for ${row.id}`
    );
    const { x, y, width, height } = row.cropRegion ?? {};
    invariant(
      [x, y, width, height].every(Number.isSafeInteger) &&
        x >= 0 &&
        y >= 0 &&
        width > 0 &&
        height > 0,
      `invalid crop region for ${row.id}`
    );
    const captures = ordered(row.captures, 'toolId', TOOLS);
    const results = [];
    for (const [toolIndex, capture] of captures.entries()) {
      const name = `${row.id}/${capture.toolId}`;
      invariant(capture.tool === TOOLS[toolIndex][1], `invalid tool name for ${name}`);
      invariant(
        typeof capture.scale === 'string' &&
          /^[1-9]\d*(?:\.\d+)?x$/.test(capture.scale) &&
          Number.isFinite(Number(capture.scale.slice(0, -1))) &&
          Number(capture.scale.slice(0, -1)) > 1 &&
          capture.scale === captures[0].scale,
        `invalid or mismatched row scale for ${name}`
      );
      invariant(
        typeof capture.date === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(capture.date) &&
          Number.isFinite(Date.parse(capture.date)) &&
          new Date(capture.date).toISOString().slice(0, 10) === capture.date,
        `invalid UTC capture date for ${name}`
      );
      invariant(
        [capture.planTier, capture.browser, capture.observation].every(singleLine),
        `plan tier, browser and observed rating basis required for ${name}`
      );
      invariant(
        [capture.run1Sec, capture.run2Sec].every(time => Number.isFinite(time) && time > 0),
        `two positive wall-clock timings required for ${name}`
      );
      const limit = Object.entries(capture.freeLimit ?? {});
      invariant(
        limit.length > 0 &&
          limit.every(([key, value]) => Object.hasOwn(LIMITS, key) && singleLine(value)),
        `observed free limit required for ${name}`
      );
      invariant(['y', 'n'].includes(capture.watermark), `invalid watermark for ${name}`);

      const stem = `bench-${capture.date}-${row.id}-${capture.toolId}`;
      const cropFile = stem + '-crop.png';
      const originalFile = stem + '-original.png';
      invariant(
        capture.cropFile === cropFile && capture.originalFile === originalFile,
        `capture filenames must match the date, row and tool for ${name}`
      );
      const crop = readCaptureFile(root, path.join(capture.date, cropFile));
      const original = readCaptureFile(root, path.join(capture.date, originalFile));
      const cropSize = pngSize(crop.bytes, cropFile);
      const originalSize = pngSize(original.bytes, originalFile);
      invariant(
        cropSize.width === width &&
          cropSize.height === height &&
          x + width <= originalSize.width &&
          y + height <= originalSize.height,
        `100% crop dimensions or bounds do not match the shared region for ${name}`
      );

      const cropPixels = await sharp(crop.bytes)
        .toColourspace('srgb')
        .ensureAlpha()
        .raw()
        .toBuffer();
      const originalPixels = await sharp(original.bytes)
        .extract({ left: x, top: y, width, height })
        .toColourspace('srgb')
        .ensureAlpha()
        .raw()
        .toBuffer();
      invariant(
        cropPixels.equals(originalPixels),
        `crop pixels differ from the shared region for ${name}`
      );

      const url = base + capture.date + '/';
      results.push({
        ...capture,
        cropUrl: url + cropFile,
        originalUrl: url + originalFile,
        cropSha256: sha(crop.bytes),
        originalSha256: sha(original.bytes),
      });
    }
    validated.push({ ...row, captures: results });
  }
  return validated;
}

function cellText(value) {
  return value
    .trim()
    .replace(/[&<>|\\`*_~[\]]/g, char => (char === '|' ? '\\|' : `&#${char.charCodeAt(0)};`));
}

function renderValidatedBenchmark(rows) {
  const header = ['Input image', ...TOOLS.map(([, label]) => label)];
  const tableRow = cells => `| ${cells.join(' | ')} |`;
  const table = [tableRow(header), tableRow(header.map(() => '---'))];
  const items = [];
  for (const row of rows) {
    const cells = row.captures.map(capture => {
      const label = `${row.label} with ${capture.tool}`;
      const limit = Object.entries(capture.freeLimit)
        .map(([key, value]) => `${LIMITS[key]}: ${cellText(value)}`)
        .join(', ');
      items.push({
        '@type': 'ListItem',
        position: items.length + 1,
        item: {
          '@type': 'ImageObject',
          name: label + ' at ' + capture.scale,
          contentUrl: capture.cropUrl,
          dateCreated: capture.date,
          description: capture.observation.trim(),
        },
      });
      return [
        `![100% crop of ${label}](${capture.cropUrl}) [100% crop](${capture.cropUrl}) · [Full export](${capture.originalUrl})<br>${cellText(capture.observation)}<br>${capture.date} UTC · ${cellText(capture.planTier)} · ${cellText(capture.browser)}`,
        `time (s): ${capture.run1Sec} / ${capture.run2Sec}`,
        `free limit: ${limit}`,
        `watermark: ${capture.watermark}`,
      ].join('<br>');
    });
    table.push(tableRow([`${row.label} (${row.captures[0].scale})`, ...cells]));
  }
  return {
    markdown: table.join('\n'),
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: 'Five-image upscaler benchmark captures',
      itemListOrder: 'https://schema.org/ItemListUnordered',
      itemListElement: items,
    },
  };
}

async function renderFlagshipBenchmark(manifest, captureDir) {
  return renderValidatedBenchmark(await validateFlagshipBenchmarkManifest(manifest, captureDir));
}

function checkedContent(post) {
  invariant(post?.slug === SLUG, 'unexpected slug');
  invariant(typeof post.content === 'string' && post.content.length > 0, 'post content required');
  return post.content;
}

function replaceLine(content, anchor, replacement) {
  const lines = content.split('\n');
  invariant(lines.filter(line => line === anchor).length === 1, `expected one anchor: ${anchor}`);
  lines[lines.indexOf(anchor)] = replacement;
  return lines.join('\n');
}

async function buildPatch(post, expectedContentHash, render) {
  const content = checkedContent(post);
  invariant(
    typeof expectedContentHash === 'string' && HASH.test(expectedContentHash),
    'expected content hash required'
  );
  invariant(sha(content) === expectedContentHash, 'post content changed since preflight');
  invariant(
    !content.includes(SECTION) && !content.includes('<!-- flagship-benchmark:'),
    'benchmark already exists'
  );

  const updated = replaceLine(
    replaceLine(content, SURVEY_NOTE, SURVEY_UPDATE),
    CONCLUSION_NOTE,
    CONCLUSION_UPDATE
  );
  const { markdown } = await render();
  const block = [
    SECTION,
    'We used one source per row at the scale shown and exported 100% crops of the same region. Timings show both runs in seconds, from upload start to download ready (open to export ready for desktop tools). Free limits reflect what we observed at the time of capture.',
    markdown,
  ].join('\n\n');
  const module = `<!-- flagship-benchmark:${sha(block)} -->\n${block}\n<!-- /flagship-benchmark -->`;
  return { content: replaceLine(updated, INSERT_BEFORE, module + '\n\n' + INSERT_BEFORE) };
}

function buildFlagshipBenchmarkPatch(post, expectedContentHash, manifest, captureDir) {
  return buildPatch(post, expectedContentHash, () => renderFlagshipBenchmark(manifest, captureDir));
}

function buildFlagshipBenchmarkRollback(post, previousContent) {
  const content = checkedContent(post);
  invariant(
    typeof previousContent === 'string' && previousContent.length > 0,
    'previous content required'
  );
  const modules = [
    ...content.matchAll(
      /^<!-- flagship-benchmark:([a-f0-9]{64}) -->\n([\s\S]*?)\n<!-- \/flagship-benchmark -->\n\n/gm
    ),
  ];
  invariant(
    modules.length === 1 && sha(modules[0][2]) === modules[0][1],
    'benchmark module missing or changed'
  );
  const restored = replaceLine(
    replaceLine(content.replace(modules[0][0], ''), SURVEY_UPDATE, SURVEY_NOTE),
    CONCLUSION_UPDATE,
    CONCLUSION_NOTE
  );
  invariant(restored === previousContent, 'post changed outside the benchmark since patch');
  return { content: previousContent };
}

function verifyBackup(schemaPath) {
  invariant(
    typeof schemaPath === 'string' && schemaPath.endsWith('.schema.sql.gz'),
    'verified .schema.sql.gz backup path required'
  );
  const dataPath = schemaPath.slice(0, -'.schema.sql.gz'.length) + '.data.sql.gz';
  for (const archive of [schemaPath, dataPath]) {
    invariant(
      fs.statSync(archive, { throwIfNoEntry: false })?.isFile(),
      `backup file missing: ${archive}`
    );
    try {
      execFileSync('gzip', ['-t', '--', archive], { stdio: 'ignore' });
    } catch {
      throw new Error(`gzip verification failed for ${archive}`);
    }
  }
}

function parseArgs(args) {
  const { values } = parseNodeArgs({
    args,
    options: {
      'init-manifest': { type: 'string' },
      'dry-run': { type: 'boolean' },
      apply: { type: 'boolean' },
      manifest: { type: 'string' },
      'capture-dir': { type: 'string' },
      'expected-content-hash': { type: 'string' },
      'backup-verified': { type: 'string' },
      'confirm-slug': { type: 'string' },
    },
  });
  if (values['init-manifest'] !== undefined) {
    invariant(
      values['init-manifest'] && Object.keys(values).length === 1,
      '--init-manifest <dir> is a standalone command'
    );
    return { mode: 'init', values };
  }
  invariant(!(values.apply && values['dry-run']), 'choose --dry-run or --apply');
  invariant(values.manifest, '--manifest <path> required');
  if (values.apply) {
    invariant(values['confirm-slug'] === SLUG, `--confirm-slug ${SLUG} required`);
    invariant(values['backup-verified'], '--backup-verified <schema.sql.gz> required');
    invariant(
      HASH.test(values['expected-content-hash'] ?? ''),
      '--expected-content-hash from dry run required'
    );
  }
  return { mode: values.apply ? 'apply' : 'dry-run', values };
}

async function getOrPatchPost(payload) {
  const key = process.env.BLOG_API_KEY;
  invariant(key, 'BLOG_API_KEY required');
  const response = await fetch(API, {
    method: payload ? 'PATCH' : 'GET',
    headers: { 'x-api-key': key, 'content-type': 'application/json' },
    body: payload && JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  invariant(response.ok, `blog API returned HTTP ${response.status}`);
  const result = await response.json();
  invariant(result.success === true, 'blog API did not confirm success');
  return result.data;
}

async function verifyPublishedCaptures(rows) {
  for (const row of rows) {
    for (const capture of row.captures) {
      for (const kind of ['crop', 'original']) {
        const url = capture[kind + 'Url'];
        const response = await fetch(url, {
          redirect: 'error',
          signal: AbortSignal.timeout(30_000),
        });
        invariant(
          response.ok &&
            sha(Buffer.from(await response.arrayBuffer())) === capture[kind + 'Sha256'],
          `published capture missing or differs from local file: ${url}`
        );
      }
    }
  }
}

async function main(args) {
  const { mode, values } = parseArgs(args);
  if (mode === 'init') {
    const dir = values['init-manifest'];
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'manifest.json');
    fs.writeFileSync(target, JSON.stringify(starterManifest(), null, 2) + '\n', { flag: 'wx' });
    console.log(target);
    return;
  }
  if (mode === 'apply') verifyBackup(values['backup-verified']);
  const manifest = JSON.parse(fs.readFileSync(values.manifest, 'utf8'));
  const rows = await validateFlagshipBenchmarkManifest(
    manifest,
    values['capture-dir'] ?? path.dirname(values.manifest)
  );
  if (mode === 'apply') await verifyPublishedCaptures(rows);

  const post = await getOrPatchPost();
  const currentContentHash = sha(checkedContent(post));
  const benchmark = renderValidatedBenchmark(rows);
  const patch = await buildPatch(
    post,
    values['expected-content-hash'] ?? currentContentHash,
    () => benchmark
  );
  const rollback = buildFlagshipBenchmarkRollback({ ...post, ...patch }, post.content);
  if (mode === 'dry-run') {
    console.log(
      JSON.stringify(
        {
          slug: SLUG,
          expectedContentHash: currentContentHash,
          patch,
          rollback,
          jsonLd: benchmark.jsonLd,
        },
        null,
        2
      )
    );
    return;
  }
  const target = path.join(path.dirname(values.manifest), 'flagship-rollback.json');
  fs.writeFileSync(target, JSON.stringify(rollback, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  // The blog API offers no atomic content-hash precondition. Apply in an exclusive editing window.
  const updated = await getOrPatchPost(patch);
  invariant(
    checkedContent(updated) === patch.content,
    `unexpected PATCH response content; inspect the post and ${target}`
  );
  console.log(`Updated ${SLUG}. Rollback payload: ${target}`);
}

module.exports = {
  SECTION,
  INSERT_BEFORE,
  SURVEY_NOTE,
  CONCLUSION_NOTE,
  starterManifest,
  parseArgs,
  main,
  verifyBackup,
  validateFlagshipBenchmarkManifest,
  renderFlagshipBenchmark,
  buildFlagshipBenchmarkPatch,
  buildFlagshipBenchmarkRollback,
};

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
