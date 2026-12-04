CREATE TABLE three_kings_sitemap_entries (
  id TEXT PRIMARY KEY NOT NULL,
  refresh_run_id TEXT NOT NULL,
  url TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT,
  position REAL NOT NULL,
  impressions INTEGER NOT NULL,
  clicks INTEGER NOT NULL,
  ctr REAL NOT NULL,
  opportunity_score REAL NOT NULL,
  position_score REAL NOT NULL,
  impression_score REAL NOT NULL,
  ctr_gap_score REAL NOT NULL,
  query_intent_score REAL NOT NULL,
  top_query TEXT,
  source_property TEXT NOT NULL,
  source_range_start TEXT NOT NULL,
  source_range_end TEXT NOT NULL,
  source_lag_days INTEGER NOT NULL DEFAULT 3,
  last_refreshed_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX three_kings_sitemap_by_run_score
  ON three_kings_sitemap_entries(refresh_run_id, opportunity_score DESC, url);
CREATE INDEX three_kings_latest_completed_run
  ON sync_runs(completed_at DESC, id DESC)
  WHERE job_type = 'three_kings_sitemap_refresh' AND status = 'completed';
