CREATE TABLE legacy_identity_blocks (
  user_id TEXT PRIMARY KEY NOT NULL,
  banned_until TEXT,
  deleted INTEGER NOT NULL CHECK (deleted IN (0, 1))
) WITHOUT ROWID;

CREATE TRIGGER prevent_session_for_blocked_legacy_user
BEFORE INSERT ON session
WHEN EXISTS (
  SELECT 1 FROM legacy_identity_blocks
  WHERE user_id = NEW.userId AND (deleted = 1 OR julianday(banned_until) > julianday('now'))
)
BEGIN
  SELECT RAISE(ABORT, 'Legacy identity is blocked');
END;

CREATE TRIGGER revoke_sessions_when_legacy_user_blocked
AFTER INSERT ON legacy_identity_blocks
WHEN NEW.deleted = 1 OR julianday(NEW.banned_until) > julianday('now')
BEGIN
  DELETE FROM session WHERE userId = NEW.user_id;
END;

CREATE TRIGGER revoke_sessions_when_legacy_block_changes
AFTER UPDATE ON legacy_identity_blocks
WHEN NEW.deleted = 1 OR julianday(NEW.banned_until) > julianday('now')
BEGIN
  DELETE FROM session WHERE userId = NEW.user_id;
END;

INSERT INTO migration_checkpoints (source, position) VALUES ('auth.users.blocks', '0/0');
