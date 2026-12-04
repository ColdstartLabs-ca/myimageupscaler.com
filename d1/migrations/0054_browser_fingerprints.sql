CREATE TABLE browser_fingerprints (
  id TEXT PRIMARY KEY NOT NULL,
  fingerprint_hash TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  UNIQUE (fingerprint_hash, user_id)
) WITHOUT ROWID;

CREATE INDEX browser_fingerprints_by_user ON browser_fingerprints(user_id);
