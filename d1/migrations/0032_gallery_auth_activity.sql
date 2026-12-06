CREATE TABLE gallery_auth_activity (
  user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  observed_at TEXT NOT NULL
) WITHOUT ROWID;

INSERT INTO gallery_auth_activity(user_id, observed_at)
SELECT userId, max(strftime('%Y-%m-%dT%H:%M:%f', max(createdAt, updatedAt)) || '000Z')
FROM session GROUP BY userId
HAVING max(strftime('%Y-%m-%dT%H:%M:%f', max(createdAt, updatedAt))) IS NOT NULL;

CREATE TRIGGER gallery_auth_activity_session_created
AFTER INSERT ON session
BEGIN
  INSERT INTO gallery_auth_activity(user_id, observed_at)
  VALUES (NEW.userId, strftime('%Y-%m-%dT%H:%M:%f', max(NEW.createdAt, NEW.updatedAt)) || '000Z')
  ON CONFLICT(user_id) DO UPDATE SET observed_at = excluded.observed_at
  WHERE excluded.observed_at > gallery_auth_activity.observed_at;
END;

CREATE TRIGGER gallery_auth_activity_session_refreshed
AFTER UPDATE OF updatedAt ON session
WHEN OLD.updatedAt IS NOT NEW.updatedAt
BEGIN
  INSERT INTO gallery_auth_activity(user_id, observed_at)
  VALUES (NEW.userId, strftime('%Y-%m-%dT%H:%M:%f', max(NEW.createdAt, NEW.updatedAt)) || '000Z')
  ON CONFLICT(user_id) DO UPDATE SET observed_at = excluded.observed_at
  WHERE excluded.observed_at > gallery_auth_activity.observed_at;
END;
