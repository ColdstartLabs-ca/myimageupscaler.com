CREATE TABLE free_credit_grants (
  id TEXT PRIMARY KEY NOT NULL,
  identity_hash TEXT NOT NULL CHECK (length(identity_hash) = 64 AND identity_hash NOT GLOB '*[^0-9a-f]*'),
  network_hash TEXT NOT NULL CHECK (length(network_hash) = 64 AND network_hash NOT GLOB '*[^0-9a-f]*'),
  user_id TEXT UNIQUE REFERENCES profiles(id) ON DELETE SET NULL,
  granted_credits INTEGER NOT NULL CHECK (granted_credits >= 0),
  created_at TEXT NOT NULL,
  decision_reason TEXT,
  policy_version TEXT
) WITHOUT ROWID;

CREATE INDEX free_credit_grants_identity_created ON free_credit_grants (identity_hash, created_at DESC);
CREATE INDEX free_credit_grants_network_created ON free_credit_grants (network_hash, created_at DESC);
