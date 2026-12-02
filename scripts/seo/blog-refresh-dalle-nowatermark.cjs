#!/usr/bin/env node
'use strict';

// Dry-run: node scripts/seo/blog-refresh-dalle-nowatermark.cjs <slug>
// Before --apply, complete the PRD's fresh schema/data backup, copy sign-off and readback gates.

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { lstatSync } = require('node:fs');
const { resolve } = require('node:path');
const { parseArgs } = require('node:util');

// Baselines from authenticated production GETs. The blog hero renders title as H1;
// the existing Markdown heading renders as H2 and stays in the article.
const plans = {
  'free-ai-upscaler-no-watermark': {
    expectedContentHash: '21004469e29f280fa03b1b6d7346652b24ec1b378bd214659ed9744c03ff11f1',
    previous: {
      title: 'Best Free AI Image Upscaler 2026: No Watermark',
      seo_title: 'Free AI Image Upscaler No Watermark: No Signup Test',
      seo_description:
        'Need a free AI image upscaler with no watermark? Compare clean exports, no-signup options, hidden limits, 4K/8K output, and quality tradeoffs.',
      opening:
        'This guide compares the best free AI image upscaler options in 2026 that avoid watermarks, signup friction, hidden limits, and low-quality exports. We tested which tools give you clean enlarged images and which ones hide the useful download behind limits.',
    },
    next: {
      title: 'Free AI Image Upscaler Without Watermark: 2026 Test',
      seo_title: 'Free AI Image Upscaler No Watermark: 2026 Test',
      seo_description:
        'Compare free AI image upscalers with no watermark. See clean exports, signup limits, 4K/8K output, and which tools put downloads behind a paywall. Try free now.',
      opening:
        'Most free upscalers add a watermark, cap the download, or ask for an account. This guide tests the free AI image upscalers that return a clean file with no watermark, and shows which ones hide the real limit until you upload. You get the test result for each tool and a free path to try the workflow now.',
    },
  },
  'how-to-upscale-dalle-images': {
    expectedContentHash: 'cb35af9357ca444bf9a35341fed62a57402e85c2663d778504c5d253f2e714e0',
    previous: {
      title: 'How to Upscale DALL-E Images: Fix Pixelation in AI Art [2026]',
      seo_title: 'How to Upscale DALL-E Images to 4K+ Free [2026]',
      seo_description:
        'DALL-E outputs 1024x1024 max. Upscale DALL-E 2 and DALL-E 3 images to 4K or 8K with AI — no quality loss, no signup. Try free now.',
      opening:
        'DALL-E 3 is one of the best AI image generators out there — but every image it creates tops out at 1024x1024 pixels. That is fine for a social post. Try to print it, crop it, or use it in a client presentation, and suddenly you are staring at soft edges and visible artifacts. A dedicated DALL-E upscaler fixes that in seconds.',
    },
    next: {
      title: 'How to Upscale ChatGPT and DALL-E Images to 4K Free [2026]',
      seo_title: 'Upscale ChatGPT and DALL-E Images to 4K Free [2026]',
      seo_description:
        'Upscale ChatGPT and DALL-E images to 4K or 8K with AI. Keep the detail in your art and avoid soft edges when you print or crop. Try it free.',
      opening:
        'Upscale ChatGPT and DALL-E images to 4K with a free AI upscaler. This guide shows how to bring out clean lines in images from DALL-E 2, DALL-E 3, and ChatGPT before you crop them, print them, or use them in a client presentation.',
    },
  },
};

const sha256 = content => createHash('sha256').update(content).digest('hex');
const matches = (post, fields) =>
  Object.entries(fields).every(([key, value]) => post[key] === value);

function replaceOpening(content, from, to) {
  const heading = /^# [^\n]+\n\n/.exec(content)?.[0];
  if (
    !heading ||
    !content.startsWith(heading + from + '\n\n') ||
    content.split(from).length !== 2
  ) {
    throw new Error('Expected exactly one reviewed opening paragraph at the start of the article');
  }
  return heading + to + content.slice(heading.length + from.length);
}

function createBuilders(slug, { previous, next, expectedContentHash }) {
  const { opening: previousOpening, ...previousFields } = previous;
  const { opening: nextOpening, ...nextFields } = next;

  function getReviewedPayloads(post) {
    if (post?.slug !== slug || post.status !== 'published') {
      throw new Error(`Expected the published post for ${slug}`);
    }
    if (typeof post.content !== 'string') throw new Error('Expected Markdown content');

    if (matches(post, previousFields)) {
      if (sha256(post.content) !== expectedContentHash) {
        throw new Error('Original content hash changed since review');
      }
      const content = replaceOpening(post.content, previousOpening, nextOpening);
      return { patch: { ...nextFields, content }, rollback: {} };
    }

    if (matches(post, nextFields)) {
      const content = replaceOpening(post.content, nextOpening, previousOpening);
      // The inverse must reproduce the exact original body before either action is safe.
      if (sha256(content) !== expectedContentHash) {
        throw new Error('Restored content hash differs from the reviewed original');
      }
      return { patch: {}, rollback: { ...previousFields, content } };
    }

    throw new Error('Title or SEO metadata differs from the reviewed before and after values');
  }

  return {
    buildPatchPayload: post => getReviewedPayloads(post).patch,
    buildRollbackPayload: post => getReviewedPayloads(post).rollback,
  };
}

const builders = Object.fromEntries(
  Object.entries(plans).map(([slug, plan]) => [slug, createBuilders(slug, plan)])
);

function verifyApplyGate(slug, confirmSlug, path) {
  if (confirmSlug !== slug) throw new Error('--confirm-slug must exactly match the requested slug');
  if (!path?.endsWith('.schema.sql.gz')) {
    throw new Error('--backup-verified requires an existing .schema.sql.gz archive');
  }
  const archive = resolve(path);
  if (!lstatSync(archive, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('--backup-verified requires a regular .schema.sql.gz file');
  }
  try {
    execFileSync('gzip', ['-t', '--', archive], { stdio: 'ignore', timeout: 30_000 });
  } catch {
    throw new Error('Schema backup failed gzip integrity verification');
  }
}

function parseOptions(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      'dry-run': { type: 'boolean' },
      apply: { type: 'boolean' },
      'backup-verified': { type: 'string' },
      'confirm-slug': { type: 'string' },
    },
  });
  const [slug] = positionals;
  if (positionals.length !== 1 || !Object.hasOwn(builders, slug)) {
    throw new Error(`Choose exactly one supported slug: ${Object.keys(builders).join(', ')}`);
  }
  if (values.apply && values['dry-run']) throw new Error('Choose either --dry-run or --apply');
  if (values.apply) verifyApplyGate(slug, values['confirm-slug'], values['backup-verified']);
  return { slug, apply: values.apply === true };
}

async function main() {
  const { slug, apply } = parseOptions(process.argv.slice(2));
  const apiKey = process.env.BLOG_API_KEY;
  if (!apiKey) throw new Error('Set BLOG_API_KEY in the environment');

  async function request(method, body) {
    const response = await fetch(`https://myimageupscaler.com/api/blog/posts/${slug}`, {
      method,
      headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Blog API ${method} failed (HTTP ${response.status})`);
    const { success, data } = await response.json();
    if (!success || !data) throw new Error(`Unexpected blog API ${method} response`);
    return data;
  }

  const post = await request('GET');
  const { buildPatchPayload } = builders[slug];
  const { content, ...fields } = buildPatchPayload(post);
  if (!content) {
    console.log(JSON.stringify({ slug, state: 'already applied', sha256: sha256(post.content) }));
    return;
  }

  if (!apply) {
    const { previous, next } = plans[slug];
    console.log(
      JSON.stringify(
        {
          slug,
          mode: 'dry-run',
          before: { ...previous, contentSha256: sha256(post.content) },
          after: { ...next, contentSha256: sha256(content) },
        },
        null,
        2
      )
    );
    return;
  }

  // The blog API has no atomic precondition. Apply only during an exclusive edit window.
  const updated = await request('PATCH', { ...fields, content });
  if (Object.keys(buildPatchPayload(updated)).length) {
    throw new Error('PATCH response did not match the reviewed target state');
  }
  console.log(JSON.stringify({ slug, state: 'applied', sha256: sha256(updated.content) }));
}

module.exports = { plans, builders, createBuilders, parseOptions, verifyApplyGate };

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
