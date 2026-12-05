CREATE TABLE provider_health_state (
  provider TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('closed', 'open', 'half_open')),
  consecutive_failures INTEGER NOT NULL CHECK (consecutive_failures >= 0),
  opened_until TEXT,
  half_open_since TEXT,
  last_failure_at TEXT,
  last_success_at TEXT,
  last_alerted_at TEXT,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE provider_health_events (
  id INTEGER PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  success INTEGER NOT NULL CHECK (success IN (0, 1)),
  failure_kind TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX provider_health_events_by_provider_time ON provider_health_events(provider, created_at, id);
