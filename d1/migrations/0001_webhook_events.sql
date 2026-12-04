CREATE TABLE webhook_events (
  id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  processed_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  status TEXT NOT NULL DEFAULT 'processing'
    CHECK (status IN ('processing', 'completed', 'failed', 'unrecoverable')),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  payload TEXT CHECK (payload IS NULL OR json_valid(payload)),
  error_message TEXT,
  completed_at TEXT,
  retry_count INTEGER DEFAULT 0,
  last_retry_at TEXT,
  recoverable INTEGER DEFAULT 1 CHECK (recoverable IN (0, 1))
);

CREATE INDEX idx_webhook_events_processed_at ON webhook_events(processed_at);
CREATE INDEX idx_webhook_events_retryable ON webhook_events(status, created_at, retry_count)
  WHERE recoverable = 1 AND status IN ('failed', 'processing');
