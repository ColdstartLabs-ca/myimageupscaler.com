CREATE TABLE legacy_session_revocations (
  session_id TEXT PRIMARY KEY NOT NULL,
  revoked_at TEXT NOT NULL
);

CREATE TRIGGER revoke_linked_native_session
AFTER INSERT ON legacy_session_revocations
BEGIN
  DELETE FROM session WHERE legacySessionId = NEW.session_id;
END;

CREATE TRIGGER reject_revoked_legacy_session
BEFORE INSERT ON session
WHEN NEW.legacySessionId IS NOT NULL
  AND EXISTS (SELECT 1 FROM legacy_session_revocations WHERE session_id = NEW.legacySessionId)
BEGIN
  SELECT RAISE(ABORT, 'Legacy session revoked');
END;
