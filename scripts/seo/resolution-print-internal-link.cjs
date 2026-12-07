const { createHash } = require('node:crypto');

const SOURCE_SLUG = 'image-resolution-guide-everything-you-need-to-know';
const TARGET_PATH = '/blog/upscale-image-for-print-300-dpi-guide';
const INSERT_AFTER = '| 24x36 inches | 7200x10800 |';
const LINK_SENTENCE = `Use the [300 DPI print preparation guide](${TARGET_PATH}) to check pixel dimensions, upscale if needed, and review the export before printing.`;

function buildResolutionPrintLinkPatch(post, expectedContentHash) {
  if (post.slug !== SOURCE_SLUG || post.status !== 'published') {
    throw new Error('Only the reviewed published resolution guide may be updated');
  }
  const { content } = post;
  if (
    typeof content !== 'string' ||
    createHash('sha256').update(content).digest('hex') !== expectedContentHash
  ) {
    throw new Error('Content changed since review; refuse to overwrite');
  }
  const insertionCount = content.split(INSERT_AFTER).length - 1;
  const targetCount = content.split(TARGET_PATH).length - 1;
  if (insertionCount !== 1) throw new Error('Reviewed print table is missing or ambiguous');
  if (targetCount === 1 && content.includes(`${INSERT_AFTER}\n\n${LINK_SENTENCE}`)) return {};
  if (targetCount !== 0)
    throw new Error('Destination already linked outside the reviewed insertion');
  return { content: content.replace(INSERT_AFTER, `${INSERT_AFTER}\n\n${LINK_SENTENCE}`) };
}

module.exports = {
  buildResolutionPrintLinkPatch,
  SOURCE_SLUG,
  TARGET_PATH,
  INSERT_AFTER,
  LINK_SENTENCE,
};
