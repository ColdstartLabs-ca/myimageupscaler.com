CREATE TRIGGER reject_legacy_session_after_password_switch
BEFORE INSERT ON session
WHEN NEW.legacySessionId IS NOT NULL
  AND EXISTS (SELECT 1 FROM native_password_authority WHERE user_id = NEW.userId)
BEGIN
  SELECT RAISE(ABORT, 'Native sign-in required');
END;

CREATE TRIGGER revoke_legacy_sessions_on_password_switch
AFTER INSERT ON native_password_authority
BEGIN
  DELETE FROM session WHERE userId = NEW.user_id AND legacySessionId IS NOT NULL;
END;
