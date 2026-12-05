CREATE TABLE gallery_expiry_notices (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  activity_anchor TEXT NOT NULL,
  queue_id TEXT REFERENCES email_lifecycle_queue(id) ON DELETE SET NULL,
  warning_sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, activity_anchor)
) WITHOUT ROWID;

CREATE INDEX gallery_expiry_notices_queue ON gallery_expiry_notices(queue_id)
  WHERE queue_id IS NOT NULL;

CREATE UNIQUE INDEX email_lifecycle_gallery_expiry_notice
  ON email_lifecycle_queue(json_extract(metadata, '$.notice_id'))
  WHERE campaign_key = 'gallery_expiry_warning' AND (status = 'pending' OR sent_at IS NOT NULL);

CREATE TRIGGER capture_gallery_expiry_warning_delivery
  AFTER UPDATE OF sent_at ON email_lifecycle_queue
  WHEN NEW.campaign_key = 'gallery_expiry_warning' AND NEW.sent_at IS NOT NULL
BEGIN
  UPDATE gallery_expiry_notices
  SET warning_sent_at = NEW.sent_at, queue_id = COALESCE(queue_id, NEW.id), updated_at = NEW.updated_at
  WHERE id = json_extract(NEW.metadata, '$.notice_id')
    AND user_id = NEW.user_id AND warning_sent_at IS NULL
    -- SQLite date functions round fractional seconds, so compare UTC seconds and fractions separately.
    AND EXISTS (
      SELECT 1 FROM (
        SELECT json_extract(NEW.metadata, '$.activity_anchor') AS anchor
      ) WHERE julianday(anchor) IS NOT NULL
        AND unixepoch(substr(activity_anchor, 1, 19) || 'Z') =
          unixepoch(substr(anchor, 1, 19) || CASE WHEN substr(anchor, -1) = 'Z' THEN 'Z' ELSE substr(anchor, -6) END)
        AND CAST('0.' || substr(activity_anchor, 21, 6) AS REAL) =
          CAST('0.' || CASE WHEN substr(anchor, 20, 1) = '.' THEN
            substr(anchor, 21, length(anchor) - 20 - CASE WHEN substr(anchor, -1) = 'Z' THEN 1 ELSE 6 END)
          ELSE '' END AS REAL)
    );
END;
