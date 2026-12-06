ALTER TABLE session ADD COLUMN legacySessionId TEXT;
CREATE UNIQUE INDEX native_auth_legacy_session ON session(legacySessionId);
