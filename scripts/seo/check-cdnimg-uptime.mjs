#!/usr/bin/env node
// Weekly cdnimg.co uptime check (marketing turnaround PRD, Phase 0 P0-5).
// Outrank hosts most legacy blog images on cdnimg.co. After the Outrank cancel,
// those images may disappear. This reads the public blog sitemap, collects every
// cdnimg.co URL from the live posts and HEADs each one. Exit 1 = some image is down.
// ponytail: detection only; build the assets.myimageupscaler.com mirror when this first fails.

const SITE = process.env.SITE_URL || 'https://myimageupscaler.com';
// Only whole image URLs: the RSC payload also carries URLs cut across chunks.
const CDN_URL = /https:\/\/cdnimg\.co\/[^"'\s)<>\\]+?\.(?:webp|png|jpe?g|gif|avif)/gi;

async function mapLimit(items, limit, fn) {
  const out = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    })
  );
  return out;
}

async function headStatus(url, retries = 2) {
  let status = 0;
  try {
    status = (await fetch(url, { method: 'HEAD', redirect: 'follow' })).status;
  } catch {
    status = 0;
  }
  // cdnimg.co returns sporadic 500s under load: only a repeated failure counts.
  if ((status < 200 || status >= 400) && retries > 0) {
    await new Promise(resolve => setTimeout(resolve, 3000));
    return headStatus(url, retries - 1);
  }
  return status;
}

async function main() {
  const sitemap = await (await fetch(`${SITE}/sitemap-blog.xml`)).text();
  const posts = [...sitemap.matchAll(/<loc>([^<]+\/blog\/[^<]+)<\/loc>/g)].map(m => m[1]);
  const pages = await mapLimit(posts, 6, async url => {
    const html = await (await fetch(url)).text();
    return [...new Set(html.match(CDN_URL) || [])].map(img => ({ url, img }));
  });
  const byImage = new Map();
  for (const { url, img } of pages.flat()) byImage.set(img, url);

  const images = [...byImage.keys()];
  const statuses = await mapLimit(images, 8, headStatus);
  const down = images
    .map((img, idx) => ({ img, post: byImage.get(img), status: statuses[idx] }))
    .filter(({ status }) => status < 200 || status >= 400);

  console.log(
    JSON.stringify({
      checkedAt: new Date().toISOString(),
      posts: posts.length,
      images: images.length,
      down,
    })
  );
  process.exit(down.length ? 1 : 0);
}

main().catch(error => {
  console.error(error);
  process.exit(2);
});
