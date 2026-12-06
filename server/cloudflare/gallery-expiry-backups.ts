import type { IGalleryExpiryRegistryRow } from '@server/services/gallery-expiry-executor.service';
import type { IAccountDatabase } from './account-database';

const canExpire = `SELECT 1 FROM gallery_expiry_verified_backups v
  WHERE v.image_id = b.image_id AND v.activity_anchor <= strftime('%Y-%m-%dT%H:%M:%f', ?1, '-30 days') || '000Z'
    AND julianday(v.warning_sent_at) <= julianday(?1, '-7 days')
    AND julianday(v.local_verified_at) BETWEEN julianday(?1, '-24 hours') AND julianday(?1)
    AND julianday(v.remote_verified_at) BETWEEN julianday(?1, '-24 hours') AND julianday(?1)`;

export async function leaseD1GalleryExpiry(
  database: IAccountDatabase,
  now: Date,
  state: 'ready' | 'deleting'
): Promise<IGalleryExpiryRegistryRow[]> {
  const candidates =
    state === 'ready'
      ? `state = 'ready' AND EXISTS (${canExpire}) ORDER BY b.registered_at, b.image_id`
      : `state = 'deleting' AND julianday(b.started_at) <= julianday(?1, '-5 minutes')
       ORDER BY b.started_at, b.image_id`;
  const [rows] = await database.batch([
    database
      .prepare(
        `UPDATE gallery_expiry_backups SET state = 'deleting', started_at = ?1, attempt_id = ?2
       WHERE image_id = (SELECT b.image_id FROM gallery_expiry_backups b WHERE ${candidates} LIMIT 1)
       RETURNING *`
      )
      .bind(now.toISOString(), crypto.randomUUID()),
  ]);
  return (
    rows.results as (Omit<IGalleryExpiryRegistryRow, 'saved_row'> & { saved_row: string })[]
  ).map(row => ({ ...row, saved_row: JSON.parse(row.saved_row) }));
}

export async function finishD1GalleryExpiry(
  database: IAccountDatabase,
  imageId: string,
  attemptId: string | null,
  now: Date
): Promise<'completed' | 'restore_required'> {
  const timestamp = now.toISOString();
  const [, , result] = await database.batch([
    database
      .prepare(
        `DELETE FROM saved_images WHERE id = ?2 AND EXISTS (
      SELECT 1 FROM gallery_expiry_backups b WHERE b.image_id = saved_images.id
        AND b.attempt_id = ?3 AND b.state = 'deleting' AND EXISTS (${canExpire})
    )`
      )
      .bind(timestamp, imageId, attemptId),
    database
      .prepare(
        `UPDATE gallery_expiry_backups SET state = 'completed', completed_at = ?1
      WHERE image_id = ?2 AND attempt_id = ?3 AND state = 'deleting'
        AND NOT EXISTS (SELECT 1 FROM saved_images WHERE id = ?2)`
      )
      .bind(timestamp, imageId, attemptId),
    database
      .prepare(
        `SELECT image_id FROM gallery_expiry_backups
      WHERE image_id = ? AND attempt_id = ? AND state = 'completed'`
      )
      .bind(imageId, attemptId),
  ]);
  return result.results.length ? 'completed' : 'restore_required';
}

export async function releaseD1GalleryExpiry(
  database: IAccountDatabase,
  imageId: string,
  attemptId: string | null,
  sourceEtag: string
): Promise<boolean> {
  const [result] = await database.batch([
    database
      .prepare(
        `UPDATE gallery_expiry_backups
      SET state = 'ready', source_etag = ?, attempt_id = NULL, started_at = NULL
      WHERE image_id = ? AND attempt_id = ? AND state = 'deleting' RETURNING image_id`
      )
      .bind(sourceEtag, imageId, attemptId),
  ]);
  return result.results.length === 1;
}
