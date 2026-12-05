CREATE TABLE quota_guard_cloudflare_samples (
  sample_day TEXT PRIMARY KEY NOT NULL,
  database_bytes INTEGER NOT NULL CHECK (database_bytes > 0),
  r2_bytes INTEGER CHECK (r2_bytes >= 0)
) WITHOUT ROWID;
