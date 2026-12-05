const { createHash } = require('node:crypto');

const SOURCE_SLUG = 'best-high-resolution-image-format';
const OLD_PATH = '/blog/best-file-type-for-printing-photos';
const OWNER_PATH = '/blog/upscale-image-for-print-300-dpi-guide';
const OLD_SENTENCE = `The [photo printing format guide](https://myimageupscaler.com${OLD_PATH}) explains why TIFF is commonly favored when preserving maximum image quality matters.`;
const OWNER_SENTENCE = `The [300 DPI print preparation guide](https://myimageupscaler.com${OWNER_PATH}) explains how to calculate required pixel dimensions before enlarging an image.`;

function buildFormatPrintCanonicalLinkPatch(post, expectedContentHash) {
  if (post.slug !== SOURCE_SLUG || post.status !== 'published') {
    throw new Error('Only the reviewed published format guide may be repaired');
  }
  const { content } = post;
  if (
    typeof content !== 'string' ||
    createHash('sha256').update(content).digest('hex') !== expectedContentHash
  ) {
    throw new Error('Content changed since review; refuse to overwrite');
  }
  const oldCount = content.split(OLD_PATH).length - 1;
  const ownerCount = content.split(OWNER_PATH).length - 1;
  if (oldCount === 0 && ownerCount === 1 && content.includes(OWNER_SENTENCE)) return {};
  if (oldCount !== 1 || ownerCount !== 0 || content.split(OLD_SENTENCE).length !== 2) {
    throw new Error('Reviewed sentence missing, ambiguous or mixed with the owner');
  }
  return { content: content.replace(OLD_SENTENCE, OWNER_SENTENCE) };
}

module.exports = { buildFormatPrintCanonicalLinkPatch, OLD_SENTENCE, OWNER_SENTENCE };
