#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { lstatSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { JUMP_LINK_FIXES } = require('./photoshop-jump-links.cjs');

// From authenticated GETs and canonical HTML checked on 2026-12-01.
const REVISIONS = {
  'how-to-upscale-midjourney-images-for-print': {
    before: {
      hash: 'b35c288c4768da34ea46aaeda0476e4fa2c34c5bcd20ab59cbb885301e2e17b1',
      fields: {
        title: 'Midjourney Max Resolution and Print Upscaling',
        seo_title: 'Midjourney Max Resolution and Print Upscaling',
        seo_description:
          'Check Midjourney image size limits, when to upscale for print, and how to prepare 4K or 8K AI art without artifacts. Try free now.',
      },
      anchor: `# Midjourney Max Resolution and Print Upscaling

As of June 2026, Midjourney V7 images start around **1024 x 1024 px** at the default square ratio and can use Subtle or Creative upscale to reach **2048 x 2048 px**, according to Midjourney's [official upscaler chart](https://docs.midjourney.com/hc/en-us/articles/32804058614669-Upscalers). Midjourney V8.1 also offers HD images at **2048 px** without a separate upscale step, according to Midjourney's [current version docs](https://docs.midjourney.com/hc/en-us/articles/32199405667853-Version).

That is enough for a sharp **6.8 x 6.8 inch** square print at 300 DPI. It is not enough for 16x20, 24x36, 4K wall art, or 8K-style print files. For those, export the largest Midjourney file first, then use an external AI upscaler to reach the print size.`,
    },
    after: {
      fields: {
        title: 'How to Upscale Midjourney Images for Print',
        seo_title: 'Midjourney Upscale for Print: Max Resolution & Sizing',
        seo_description:
          'Find Midjourney’s max resolution, calculate the pixels your print needs at 300 DPI, and learn when to use an external upscaler for larger prints.',
      },
      anchor: `# How to Upscale Midjourney Images for Print

To upscale Midjourney images for print, download the largest file your version offers and compare its pixel dimensions with your target print size. A **2048 × 2048 px** square covers about **6.8 × 6.8 inches at 300 DPI**. Midjourney’s [resolution chart](https://docs.midjourney.com/hc/en-us/articles/32804058614669-Upscalers) shows how its output varies by aspect ratio. If your print needs more pixels, upscale a copy and inspect fine details before ordering.`,
    },
  },
  'how-to-upscale-a-logo-without-losing-quality': {
    before: {
      hash: '25775bd11a114e922dd81ef6dc87b4c35b1256793e7ebe6f94079fd156c28f4e',
      fields: {
        title: 'How to Upscale a Logo Without Losing Quality [2026]',
        seo_title: 'Upscale a Logo Without Losing Quality — Free AI Tool [2026]',
        seo_description:
          'Scale up any logo to full resolution without jagged edges or blur. AI preserves crisp lines and text. Free online logo upscaler — no signup, no watermark.',
      },
      anchor: `# How to Upscale a Logo Without Losing Quality [2026]

You found the logo file — finally. It's buried in an old email, sized at 200×80 pixels. Now you need it on a 6-foot banner for the trade show next week.

This is one of the most common design emergencies people face. The logo exists, but it's too small. Traditional resizing just makes it blurry. Recreating the logo from scratch takes time you don't have.

AI upscaling is the answer most people haven't tried yet. This guide covers everything you need to know — when to use it, how it works, and how to get the sharpest results from even the smallest logo file.`,
    },
    after: {
      fields: {
        title: 'How to Upscale a PNG Logo Without Losing Quality',
        seo_title: 'Upscale a PNG Logo Without Losing Quality',
        seo_description:
          'Learn how to upscale a PNG logo with crisp edges, check small lettering and transparency after resizing, and decide when to use an SVG instead.',
      },
      anchor: `# How to Upscale a PNG Logo Without Losing Quality

To upscale a PNG logo with crisp edges, start with the largest original and enlarge a copy to the size you need. Check curves, small lettering, and transparent edges at 100% before exporting as PNG. If the source is very soft or you need the same logo at many sizes, use the original SVG or recreate it as a vector.`,
    },
  },
  'photoshop-upscale-image': {
    before: {
      hash: '9d9b92103fc566f838b221d065ac527a30825f0e2212a762ad88d6a0fa0132d2',
      fields: {
        title: 'How to Upscale Images in Photoshop: Preserve Details vs Super Resolution',
        seo_title: 'How to Upscale an Image in Photoshop [2026]',
        seo_description:
          'Upscale images in Photoshop with Preserve Details 2.0, Super Resolution, Neural Filters, batch workflows, and print-size settings.',
      },
      anchor:
        'To upscale an image in Photoshop, open **Image > Image Size**, turn on **Resample**, choose **Preserve Details 2.0**, enter the target width or height, tune **Reduce Noise**, then click **OK**. For RAW, DNG, TIFF, or HEIC files, use **Camera Raw > Enhance > Super Resolution** instead.',
    },
    after: {
      fields: {
        title: 'How to Upscale Images in Photoshop: Preserve Details vs Super Resolution',
        seo_title: 'Upscale Images in Photoshop: Generative vs Resize',
        seo_description:
          'Learn how to upscale an image in Photoshop. Compare Generative Upscale with Preserve Details 2.0 and choose the right method for photos or exact sizing.',
      },
      anchor: `To upscale an image in Photoshop to exact pixel dimensions, open **Image > Image Size**, enable **Resample**, and choose **Preserve Details 2.0**. For a low-resolution photo that needs more visible texture, compare the result with **Generative Upscale**. For compatible raw files, you can also use **Super Resolution** in Camera Raw.

### Generative Upscale vs. Preserve Details 2.0

| Method | When to use it | What to check |
| --- | --- | --- |
| [Generative Upscale](https://helpx.adobe.com/photoshop/desktop/repair-retouch/clean-restore-images/enhance-image-quality-with-generative-upscale.html) | Use **Image > Generative Upscale** when a low-resolution photo could benefit from AI-generated detail. Choose a model and scale. | Adobe charges generative credits. Inspect faces, text, and fine textures at 100% because the model can introduce changes. |
| Preserve Details 2.0 | Use **Image > Image Size** when you need an exact width or height and want to stay close to the source. | Adjust **Reduce Noise** and check for soft edges or halos at the target size. |

If you only need to enlarge a photo and do not have Photoshop handy, try [MyImageUpscaler in your browser](/tools/ai-image-upscaler) and review the result at your target size.`,
    },
  },
};

const PHOTOSHOP_JUMP_LINKS = [
  {
    to: 'how-to-upsample-images-in-photoshop-with-preserve-details-20',
    heading: 'How to Upsample Images in Photoshop with Preserve Details 2.0',
  },
  {
    to: 'how-to-use-photoshop-super-resolution-to-upscale-raw-files',
    heading: 'How to Use Photoshop Super Resolution to Upscale RAW Files',
  },
  ...JUMP_LINK_FIXES,
];

const hash = content => createHash('sha256').update(content).digest('hex');
const count = (content, anchor) => content.split(anchor).length - 1;

function verifyJumpLinks(content) {
  const headings = Array.from(content.matchAll(/^ {0,3}##[ \t]+(.+)$/gm), match => match[1]);
  // Match the blog renderer's IDs for the article's plain-text H2s.
  const ids = headings.map(heading =>
    heading
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 80)
  );
  for (const { heading, from, to } of PHOTOSHOP_JUMP_LINKS) {
    if (
      !headings.includes(heading) ||
      ids.filter(id => id === to).length !== 1 ||
      count(content, `](#${to})`) !== 1 ||
      (from && count(content, `](#${from})`) !== 0)
    ) {
      throw new Error(`Photoshop jump link or heading changed: ${to}`);
    }
  }
}

function verifyAnchor(content, anchor) {
  const [first, second] = anchor.split('\n\n');
  const opening = first.startsWith('# ') ? second : first;
  if (count(content, opening) !== 1 || count(content, anchor) !== 1) {
    throw new Error('Opening anchor must occur exactly once');
  }
}

function createBuilders(revisions) {
  function build(post, rollback) {
    if (!Object.hasOwn(revisions, post?.slug)) throw new Error('Unexpected blog slug');
    if (post.status !== 'published') throw new Error('The blog post must be published');
    const { before, after } = revisions[post.slug];
    if (typeof post.content !== 'string') throw new Error('Post content is required');

    const isOriginal = hash(post.content) === before.hash;
    const current = isOriginal ? before : after;
    const target = isOriginal ? after : before;
    if (!isOriginal && count(post.content, current.anchor) !== 1) {
      throw new Error('Content hash differs from the reviewed revisions');
    }
    verifyAnchor(post.content, current.anchor);
    const content = post.content.replace(current.anchor, () => target.anchor);
    if (!isOriginal && hash(content) !== before.hash) {
      throw new Error('Content hash differs from the reviewed revisions');
    }
    verifyAnchor(content, target.anchor);

    if (post.slug === 'photoshop-upscale-image') {
      verifyJumpLinks(post.content);
      verifyJumpLinks(content);
    }
    for (const [field, value] of Object.entries(current.fields)) {
      if (post[field] !== value) throw new Error(`Reviewed ${field} has changed`);
    }
    if (isOriginal === rollback) return {};

    const changedFields = Object.entries(target.fields).filter(
      ([field, value]) => current.fields[field] !== value
    );
    return { ...Object.fromEntries(changedFields), content };
  }

  return {
    buildPatchPayload: post => build(post, false),
    buildRollbackPayload: post => build(post, true),
  };
}

const { buildPatchPayload, buildRollbackPayload } = createBuilders(REVISIONS);

function parseCliArgs(args) {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      slug: { type: 'string' },
      'dry-run': { type: 'boolean' },
      apply: { type: 'boolean' },
      rollback: { type: 'boolean' },
      'backup-verified': { type: 'string' },
      'confirm-slug': { type: 'string' },
    },
  });
  if (new Set(tokens.map(token => token.name)).size !== tokens.length) {
    throw new Error('Pass each option at most once');
  }
  if (!Object.hasOwn(REVISIONS, values.slug)) throw new Error('Pass a supported --slug');
  if (values.apply && values['dry-run']) throw new Error('Choose either --dry-run or --apply');

  const backup = values['backup-verified'];
  if (values.apply && !backup) throw new Error('--apply requires --backup-verified');
  if (values.apply && values['confirm-slug'] !== values.slug) {
    throw new Error('--apply requires --confirm-slug matching --slug');
  }
  return { slug: values.slug, apply: !!values.apply, rollback: !!values.rollback, backup };
}

function validateBackupArchive(backup) {
  if (
    typeof backup !== 'string' ||
    !backup.endsWith('.schema.sql.gz') ||
    !lstatSync(backup, { throwIfNoEntry: false })?.isFile()
  ) {
    throw new Error('Provide an existing regular .schema.sql.gz backup file');
  }
  const result = spawnSync('gzip', ['-t', '--', backup], { stdio: 'ignore' });
  if (result.status !== 0) throw new Error('Schema backup failed gzip integrity verification');
}

async function runCli(args) {
  const { slug, apply, rollback, backup } = parseCliArgs(args);
  if (apply) validateBackupArchive(backup);

  const key = process.env.BLOG_API_KEY;
  if (!key) throw new Error('Set BLOG_API_KEY in the environment');
  const url = `https://myimageupscaler.com/api/blog/posts/${slug}`;
  async function request(method, payload) {
    const response = await fetch(url, {
      method,
      headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`${method} ${slug} failed (HTTP ${response.status})`);
    const result = await response.json();
    if (result.success !== true || result.data?.slug !== slug) {
      throw new Error(`${method} returned an unexpected post`);
    }
    return result.data;
  }

  const build = rollback ? buildRollbackPayload : buildPatchPayload;
  const payload = build(await request('GET'));
  if (!apply) {
    console.log(JSON.stringify({ mode: 'dry-run', slug, rollback, payload }, null, 2));
    return;
  }
  if (Object.keys(payload).length === 0) {
    console.log(`${slug} is already in the requested state`);
    return;
  }

  // The blog API offers no conditional PATCH. Use a window with no other writers on this slug.
  const updated = await request('PATCH', payload);
  if (Object.keys(build(updated)).length !== 0) {
    throw new Error('PATCH returned an unexpected revision. Recheck the post before retrying');
  }
  console.log(`${slug} ${rollback ? 'rolled back' : 'updated'}`);
}

if (require.main === module) {
  runCli(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  buildPatchPayload,
  buildRollbackPayload,
  createBuilders,
  parseCliArgs,
  PHOTOSHOP_JUMP_LINKS,
  REVISIONS,
  validateBackupArchive,
};
