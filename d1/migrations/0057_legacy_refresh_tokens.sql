CREATE TABLE legacy_refresh_token (
  token_hash TEXT PRIMARY KEY NOT NULL,
  source_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  -- 0 = usable, 1 = spent or revoked, 2 = claimed by an exchange in progress
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1, 2))
) WITHOUT ROWID;

CREATE UNIQUE INDEX legacy_refresh_token_source ON legacy_refresh_token(source_id);

CREATE INDEX legacy_refresh_token_session ON legacy_refresh_token(session_id);

INSERT INTO migration_checkpoints (source, position) VALUES ('auth.refresh_tokens', '0/0');
