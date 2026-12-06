CREATE TABLE processing_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  input_image_path TEXT NOT NULL,
  output_image_path TEXT,
  credits_used INTEGER NOT NULL DEFAULT 1,
  processing_mode TEXT NOT NULL DEFAULT 'standard'
    CHECK (processing_mode IN ('standard', 'enhanced', 'gentle', 'portrait', 'product')),
  settings TEXT DEFAULT '{}' CHECK (settings IS NULL OR json_valid(settings)),
  error_message TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  updated_at TEXT NOT NULL,
  model_id TEXT,
  quality_tier TEXT,
  scale INTEGER,
  effective_resolution TEXT,
  provider_cost_usd REAL,
  credits_charged INTEGER
) WITHOUT ROWID;

CREATE INDEX processing_jobs_user_status_completed
  ON processing_jobs (user_id, status, completed_at DESC);
CREATE INDEX processing_jobs_created_model ON processing_jobs (created_at DESC, model_id);
