CREATE TABLE cron_job_health (
  job_key TEXT PRIMARY KEY NOT NULL CHECK (length(trim(job_key)) > 0),
  last_success_at TEXT NOT NULL,
  counts TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(counts) AND json_type(counts) = 'object'),
  updated_at TEXT NOT NULL
) WITHOUT ROWID;
