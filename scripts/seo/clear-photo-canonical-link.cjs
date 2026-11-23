const { createHash } = require('node:crypto');

// Normal public GET on 2026-11-23: the old target 308s to the existing owner.
// Preserve anchor text, surrounding prose, metadata, CTAs and every other link.
const SOURCE_SLUG = 'how-to-clear-up-a-photo';
const OLD_LINK = '](https://myimageupscaler.com/blog/why-are-my-photos-blurry)';
const OWNER_LINK = '](https://myimageupscaler.com/blog/best-app-for-unblurring-photos)';

function buildClearPhotoCanonicalLinkPatch(post, expectedContentHash) {
  if (post.slug !== SOURCE_SLUG || post.status !== 'published') {
    throw new Error('Only the reviewed published clear-photo guide may be repaired');
  }
  const { content } = post;
  if (
    typeof content !== 'string' ||
    createHash('sha256').update(content).digest('hex') !== expectedContentHash
  ) {
    throw new Error('Content changed since review; refuse to overwrite');
  }
  const oldCount = content.split(OLD_LINK).length - 1;
  const ownerCount = content.split(OWNER_LINK).length - 1;
  if (oldCount === 0 && ownerCount === 1) return {};
  if (oldCount !== 1 || ownerCount !== 0) {
    throw new Error('Source link missing, ambiguous or already mixed with the owner');
  }
  return { content: content.replace(OLD_LINK, OWNER_LINK) };
}

module.exports = { buildClearPhotoCanonicalLinkPatch };
