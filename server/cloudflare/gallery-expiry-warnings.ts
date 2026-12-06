import type { IQueueGalleryExpiryWarningsResult } from '@server/services/gallery-expiry-warning.service';
import type { IAccountDatabase } from './account-database';

export const GALLERY_EXPIRY_WARNING_CAMPAIGN_KEY = 'gallery_expiry_warning';
export const GALLERY_EXPIRY_CTA_DESTINATION = '/dashboard/gallery';
export const GALLERY_EXPIRY_WARNING_INACTIVITY_DAYS = 23;

const eligible = `FROM gallery_expiry_account_state a
  WHERE a.auth_activity <= ?1 AND a.activity_anchor <= ?1 AND a.has_gallery = 1
    AND a.is_paid = 0 AND a.balance_known = 1 AND a.email_verified = 1
    AND EXISTS (SELECT 1 FROM email_lifecycle_campaigns c
      WHERE c.key = 'gallery_expiry_warning' AND c.email_type = 'transactional' AND c.enabled = 1)`;

const selectable = `AND NOT EXISTS (
    SELECT 1 FROM gallery_expiry_notices n
    WHERE n.user_id = a.user_id AND n.activity_anchor = a.activity_anchor
      AND (n.warning_sent_at IS NOT NULL OR EXISTS (
        SELECT 1 FROM email_lifecycle_queue q WHERE q.id = n.queue_id
          AND q.campaign_key = 'gallery_expiry_warning' AND (q.status = 'pending' OR q.sent_at IS NOT NULL)
      ))
  )`;

const proposals = `WITH proposal AS (
  SELECT json_extract(value, '$.userId') AS user_id, json_extract(value, '$.anchor') AS anchor,
    json_extract(value, '$.notice') AS notice_id, json_extract(value, '$.queue') AS queue_id,
    json_extract(value, '$.event') AS event_id FROM json_each(?2)
), eligible AS (
  SELECT a.user_id, a.activity_anchor, a.email, a.name ${eligible}
) `;

export async function queueD1GalleryExpiryWarnings(
  database: IAccountDatabase,
  limit: number,
  now: Date
): Promise<IQueueGalleryExpiryWarningsResult> {
  const timestamp = now.toISOString();
  const cutoff = new Date(now.getTime() - GALLERY_EXPIRY_WARNING_INACTIVITY_DAYS * 86_400_000)
    .toISOString()
    .replace('Z', '000Z');
  const [, candidates] = await database.batch([
    database
      .prepare(
        `WITH stale AS MATERIALIZED (
          SELECT s.id, s.reason FROM gallery_expiry_warning_queue_state s
          JOIN email_lifecycle_queue q ON q.id = s.id
          WHERE s.reason IS NOT NULL AND s.reason <> 'gallery_expiry_activity_unavailable'
          ORDER BY q.created_at, q.id LIMIT 50
        )
        UPDATE email_lifecycle_queue SET status = 'cancelled',
          reason = (SELECT reason FROM stale WHERE id = email_lifecycle_queue.id),
          updated_at = ?1, processing_claim_id = NULL, processing_claimed_at = NULL
        WHERE id IN (SELECT id FROM stale) AND status = 'pending' AND delivery_started_at IS NULL`
      )
      .bind(timestamp),
    database
      .prepare(
        `SELECT a.user_id AS userId, a.activity_anchor AS anchor ${eligible}
         ${selectable} ORDER BY a.activity_anchor, a.user_id LIMIT ?2`
      )
      .bind(cutoff, limit),
  ]);
  const rows = (candidates.results as { userId: string; anchor: string }[]).map(row => ({
    ...row,
    notice: crypto.randomUUID(),
    queue: crypto.randomUUID(),
    event: crypto.randomUUID(),
  }));
  const result = { scanned: rows.length, warned: 0, recovered: 0, failed: 0, alreadyDelivered: 0 };
  if (!rows.length) return result;
  const proposedRows = JSON.stringify(rows);
  const inputs = [cutoff, proposedRows, timestamp] as const;
  const [, inserted, , linked] = await database.batch([
    database
      .prepare(
        proposals +
          `INSERT INTO gallery_expiry_notices
      (id, user_id, activity_anchor, created_at, updated_at)
      SELECT p.notice_id, e.user_id, e.activity_anchor, ?3, ?3 FROM proposal p
      JOIN eligible e ON e.user_id = p.user_id AND e.activity_anchor = p.anchor WHERE true
      ON CONFLICT(user_id, activity_anchor) DO NOTHING`
      )
      .bind(...inputs),
    database
      .prepare(
        proposals +
          `INSERT INTO email_lifecycle_queue
      (id, user_id, campaign_key, recipient_email, scheduled_for, created_at, updated_at, template_data, metadata)
      SELECT p.queue_id, e.user_id, 'gallery_expiry_warning', e.email, ?3, ?3, ?3,
        json_object('userName', COALESCE(NULLIF(e.name, ''), 'there'), 'ctaUrl', '/dashboard/gallery'),
        json_object('notice_id', n.id, 'activity_anchor', e.activity_anchor, 'cta_destination', '/dashboard/gallery')
      FROM proposal p JOIN eligible e ON e.user_id = p.user_id AND e.activity_anchor = p.anchor
      JOIN gallery_expiry_notices n ON n.user_id = e.user_id AND n.activity_anchor = e.activity_anchor
      WHERE n.warning_sent_at IS NULL ON CONFLICT DO NOTHING RETURNING id`
      )
      .bind(...inputs),
    database
      .prepare(
        `INSERT INTO email_lifecycle_events (id, queue_id, user_id, event_type, campaign_key, metadata, occurred_at)
      SELECT json_extract(p.value, '$.event'), q.id, q.user_id, 'queued', q.campaign_key,
        json_object('scheduledFor', q.scheduled_for), ?2
      FROM json_each(?1) p JOIN email_lifecycle_queue q ON q.id = json_extract(p.value, '$.queue')`
      )
      .bind(proposedRows, timestamp),
    database
      .prepare(
        proposals +
          `, links AS MATERIALIZED (
      SELECT n.id, q.id AS queue_id FROM proposal p
      JOIN eligible e ON e.user_id = p.user_id AND e.activity_anchor = p.anchor
      JOIN gallery_expiry_notices n ON n.user_id = e.user_id AND n.activity_anchor = e.activity_anchor
      JOIN email_lifecycle_queue q ON q.user_id = n.user_id AND q.campaign_key = 'gallery_expiry_warning'
        AND q.status = 'pending' AND q.delivery_started_at IS NULL
        AND json_extract(q.metadata, '$.notice_id') = n.id
      JOIN gallery_expiry_warning_queue_state s ON s.id = q.id AND s.reason IS NULL
      WHERE n.warning_sent_at IS NULL AND n.queue_id IS NOT q.id
    ) UPDATE gallery_expiry_notices
      SET queue_id = (SELECT queue_id FROM links WHERE id = gallery_expiry_notices.id), updated_at = ?3
      WHERE id IN (SELECT id FROM links) RETURNING id`
      )
      .bind(...inputs),
  ]);
  result.warned = inserted.results.length;
  result.recovered = Math.max(0, linked.results.length - result.warned);
  return result;
}
