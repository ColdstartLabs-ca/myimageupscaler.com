import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { queueD1GalleryExpiryWarnings } from '@server/cloudflare/gallery-expiry-warnings';

export {
  GALLERY_EXPIRY_WARNING_CAMPAIGN_KEY,
  GALLERY_EXPIRY_CTA_DESTINATION,
  GALLERY_EXPIRY_WARNING_INACTIVITY_DAYS,
} from '@server/cloudflare/gallery-expiry-warnings';

/**
 * PRD-SQR-04 Phase 2 — gallery expiry warning eligibility and dedup.
 *
 * This service only reads candidates and enqueues warnings. It never deletes
 * queue rows, notice rows, or storage objects. Delivery proof lives on
 * `gallery_expiry_notices.warning_sent_at`, so pruning the queue cannot lose it.
 */

const GALLERY_EXPIRY_CANDIDATE_MAX = 50;
const GALLERY_EXPIRY_CANDIDATE_MIN = 1;

export interface IGalleryExpiryWarningCandidate {
  user_id: string;
  activity_anchor: string;
}

export interface IQueueGalleryExpiryWarningsOptions {
  limit?: number;
}

export interface IQueueGalleryExpiryWarningsResult {
  /** Candidates returned by the eligibility RPC for this run. */
  scanned: number;
  /** New pending warnings created this run. */
  warned: number;
  /** Lost-response recoveries: an existing pending warning was re-linked. */
  recovered: number;
  /** Candidates that could not be queued or recovered. */
  failed: number;
  /** Candidates already carrying real delivery proof for the current period. */
  alreadyDelivered: number;
}

function clampLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit)) return GALLERY_EXPIRY_CANDIDATE_MAX;
  return Math.min(
    Math.max(Math.trunc(limit as number), GALLERY_EXPIRY_CANDIDATE_MIN),
    GALLERY_EXPIRY_CANDIDATE_MAX
  );
}

export async function queueGalleryExpiryWarnings(
  options: IQueueGalleryExpiryWarningsOptions = {}
): Promise<IQueueGalleryExpiryWarningsResult> {
  return queueD1GalleryExpiryWarnings(
    configuredApplicationDatabase(),
    clampLimit(options.limit),
    new Date()
  );
}
