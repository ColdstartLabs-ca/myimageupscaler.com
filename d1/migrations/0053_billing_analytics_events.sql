CREATE TABLE billing_analytics_events (
  event_key TEXT PRIMARY KEY NOT NULL,
  event_name TEXT NOT NULL,
  source_object_id TEXT NOT NULL,
  lifecycle_action TEXT NOT NULL,
  user_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z','now')),
  UNIQUE(event_name, source_object_id, lifecycle_action)
) WITHOUT ROWID;

CREATE INDEX billing_analytics_events_by_object
  ON billing_analytics_events(source_object_id, created_at DESC);
