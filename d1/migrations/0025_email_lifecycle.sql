CREATE TABLE email_preferences (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  marketing_emails INTEGER NOT NULL DEFAULT 1 CHECK (marketing_emails IN (0, 1)),
  product_updates INTEGER NOT NULL DEFAULT 1 CHECK (product_updates IN (0, 1)),
  low_credit_alerts INTEGER NOT NULL DEFAULT 1 CHECK (low_credit_alerts IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE email_lifecycle_campaigns (
  id TEXT PRIMARY KEY NOT NULL,
  key TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  template_name TEXT NOT NULL,
  email_type TEXT NOT NULL CHECK (email_type IN ('transactional', 'marketing')),
  preference_key TEXT CHECK (
    preference_key IN ('marketing_emails', 'product_updates', 'low_credit_alerts')
  ),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  cooldown_days INTEGER NOT NULL DEFAULT 7,
  sort_priority INTEGER NOT NULL DEFAULT 0,
  priority TEXT NOT NULL DEFAULT 'lifecycle'
    CHECK (priority IN ('transactional', 'revenue_critical', 'lifecycle', 'education')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE email_queue_pruning_runs (
  id TEXT PRIMARY KEY NOT NULL,
  policy_version TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('dry_run', 'applied', 'rolled_back')),
  queue_snapshot_at TEXT NOT NULL,
  candidate_count INTEGER NOT NULL CHECK (candidate_count >= 0),
  candidate_checksum TEXT NOT NULL,
  summary_by_decision TEXT NOT NULL DEFAULT '{}' CHECK (json_type(summary_by_decision) = 'object'),
  summary_by_reason TEXT NOT NULL DEFAULT '{}' CHECK (json_type(summary_by_reason) = 'object'),
  summary_by_campaign TEXT NOT NULL DEFAULT '{}' CHECK (json_type(summary_by_campaign) = 'object'),
  summary_by_country TEXT NOT NULL DEFAULT '{}' CHECK (json_type(summary_by_country) = 'object'),
  summary_by_band TEXT NOT NULL DEFAULT '{}' CHECK (json_type(summary_by_band) = 'object'),
  created_at TEXT NOT NULL,
  applied_at TEXT,
  rolled_back_at TEXT
) WITHOUT ROWID;

CREATE TABLE email_lifecycle_queue (
  id TEXT PRIMARY KEY NOT NULL,
  campaign_key TEXT NOT NULL REFERENCES email_lifecycle_campaigns(key) ON DELETE CASCADE,
  user_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
  recipient_email TEXT NOT NULL,
  scheduled_for TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'failed', 'skipped', 'cancelled')),
  reason TEXT,
  template_data TEXT NOT NULL DEFAULT '{}' CHECK (json_type(template_data) = 'object'),
  metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_type(metadata) = 'object'),
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  subscription_id TEXT,
  processing_claim_id TEXT,
  processing_claimed_at TEXT,
  recipient_value_score INTEGER,
  recipient_value_band TEXT
    CHECK (recipient_value_band IN ('protected', 'high', 'medium', 'experiment', 'cancel')),
  recipient_value_decision TEXT
    CHECK (recipient_value_decision IN ('protected', 'keep_high', 'keep_medium', 'hold_experiment', 'cancel')),
  recipient_value_reasons TEXT NOT NULL DEFAULT '[]' CHECK (json_type(recipient_value_reasons) = 'array'),
  recipient_value_policy_version TEXT,
  recipient_value_classified_at TEXT,
  recipient_value_run_id TEXT REFERENCES email_queue_pruning_runs(id) ON DELETE SET NULL,
  recipient_value_holdout_released_at TEXT
) WITHOUT ROWID;

CREATE TABLE email_lifecycle_events (
  id TEXT PRIMARY KEY NOT NULL,
  queue_id TEXT REFERENCES email_lifecycle_queue(id) ON DELETE SET NULL,
  user_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'queued', 'sent', 'skipped', 'failed', 'clicked', 'returned',
      'purchased_after_email', 'unsubscribed', 'suppressed_frequency_cap', 'suppressed_preference'
    )
  ),
  campaign_key TEXT,
  metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_type(metadata) = 'object'),
  occurred_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE email_queue_pruning_run_items (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES email_queue_pruning_runs(id) ON DELETE CASCADE,
  queue_id TEXT NOT NULL REFERENCES email_lifecycle_queue(id) ON DELETE CASCADE,
  queue_updated_at TEXT NOT NULL,
  recipient_value_score INTEGER NOT NULL,
  recipient_value_band TEXT NOT NULL,
  recipient_value_decision TEXT NOT NULL,
  recipient_value_reasons TEXT NOT NULL DEFAULT '[]' CHECK (json_type(recipient_value_reasons) = 'array'),
  recipient_value_policy_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, queue_id)
) WITHOUT ROWID;

CREATE UNIQUE INDEX email_lifecycle_queue_pending
  ON email_lifecycle_queue(user_id, campaign_key) WHERE status = 'pending';
CREATE INDEX email_lifecycle_queue_due
  ON email_lifecycle_queue(scheduled_for, processing_claimed_at, id) WHERE status = 'pending';
CREATE INDEX email_lifecycle_queue_subscription
  ON email_lifecycle_queue(subscription_id, campaign_key, status);
CREATE INDEX email_lifecycle_queue_campaign_created
  ON email_lifecycle_queue(campaign_key, created_at DESC);
CREATE INDEX email_lifecycle_events_user_time
  ON email_lifecycle_events(user_id, occurred_at DESC);
CREATE INDEX email_lifecycle_events_queue
  ON email_lifecycle_events(queue_id);
