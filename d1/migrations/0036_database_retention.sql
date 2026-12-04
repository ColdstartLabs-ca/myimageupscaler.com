CREATE TABLE sync_runs (
  id TEXT PRIMARY KEY NOT NULL,
  job_type TEXT NOT NULL
    CHECK (job_type IN ('expiration_check', 'webhook_recovery', 'full_reconciliation', 'three_kings_sitemap_refresh')),
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  records_processed INTEGER DEFAULT 0,
  records_fixed INTEGER DEFAULT 0,
  discrepancies_found INTEGER DEFAULT 0,
  error_message TEXT,
  metadata TEXT CHECK (metadata IS NULL OR json_valid(metadata)),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX sync_runs_status_created ON sync_runs(status, julianday(created_at), id);
CREATE INDEX sync_runs_job_status_started ON sync_runs(job_type, status, started_at DESC);

CREATE INDEX email_queue_retention ON email_lifecycle_queue(julianday(updated_at), id)
  WHERE status IN ('skipped', 'cancelled', 'failed') AND sent_at IS NULL;
CREATE INDEX email_queue_pruning_parent ON email_queue_pruning_run_items(queue_id);
CREATE INDEX webhook_payload_retention ON webhook_events(julianday(created_at), id)
  WHERE status = 'completed' AND payload IS NOT NULL;
