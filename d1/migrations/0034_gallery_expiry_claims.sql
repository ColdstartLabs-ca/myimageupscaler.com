CREATE INDEX saved_images_storage_path ON saved_images(storage_path);

CREATE INDEX gallery_expiry_backups_ready ON gallery_expiry_backups(registered_at, image_id)
  WHERE state = 'ready';

CREATE INDEX gallery_expiry_backups_in_progress ON gallery_expiry_backups(started_at, image_id)
  WHERE state = 'deleting';

CREATE VIEW gallery_expiry_verified_backups AS
WITH backup AS (
  SELECT b.*, json_extract(b.saved_row, '$.created_at') AS saved_at
  FROM gallery_expiry_backups b
)
SELECT b.image_id, a.activity_anchor, n.warning_sent_at, b.local_verified_at, b.remote_verified_at
FROM backup b
JOIN saved_images si ON si.id = b.image_id AND si.user_id = b.user_id
  AND si.storage_path = b.storage_path AND si.storage_backend = 'r2'
JOIN gallery_expiry_account_state a ON a.user_id = b.user_id
JOIN gallery_expiry_notices n ON n.user_id = b.user_id AND n.activity_anchor = a.activity_anchor
WHERE a.is_paid = 0 AND a.balance_known = 1 AND a.email_verified = 1
  AND n.warning_sent_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM saved_images other WHERE other.storage_path = b.storage_path AND other.id <> b.image_id
  )
  AND (SELECT count(*) FROM json_each(b.saved_row)) = 11
  AND json_extract(b.saved_row, '$.original_filename') = si.original_filename
  AND json_extract(b.saved_row, '$.file_size_bytes') = si.file_size_bytes
  AND json_extract(b.saved_row, '$.width') = si.width
  AND json_extract(b.saved_row, '$.height') = si.height
  AND json_extract(b.saved_row, '$.model_used') = si.model_used
  AND json_extract(b.saved_row, '$.processing_mode') = si.processing_mode
  AND julianday(b.saved_at) IS NOT NULL
  AND unixepoch(substr(b.saved_at, 1, 19) || CASE WHEN substr(b.saved_at, -1) = 'Z' THEN 'Z' ELSE substr(b.saved_at, -6) END)
    = unixepoch(substr(si.created_at, 1, 19) || 'Z')
  AND CAST('0.' || CASE WHEN substr(b.saved_at, 20, 1) = '.' THEN
    substr(b.saved_at, 21, length(b.saved_at) - 20 - CASE WHEN substr(b.saved_at, -1) = 'Z' THEN 1 ELSE 6 END)
  ELSE '' END AS REAL) = CAST('0.' || substr(si.created_at, 21, 6) AS REAL);
