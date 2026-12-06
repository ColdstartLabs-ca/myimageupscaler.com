CREATE TABLE cutover_webhook_inbox (
  event_id TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  epoch INTEGER NOT NULL CHECK (epoch > 0),
  received_at INTEGER NOT NULL,
  lease_id TEXT,
  lease_expires_at INTEGER,
  delivered_at INTEGER,
  delivery_proof TEXT
) WITHOUT ROWID;

CREATE INDEX idx_cutover_webhook_inbox_pending
  ON cutover_webhook_inbox(received_at, event_id) WHERE delivered_at IS NULL;
