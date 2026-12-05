ALTER TABLE email_lifecycle_queue ADD COLUMN delivery_started_at TEXT;

CREATE INDEX email_lifecycle_marketing_sent_time
  ON email_lifecycle_queue(julianday(sent_at), campaign_key) WHERE status = 'sent';

CREATE INDEX email_lifecycle_marketing_claim_time
  ON email_lifecycle_queue(julianday(processing_claimed_at), campaign_key)
  WHERE status = 'pending' AND processing_claim_id IS NOT NULL;

CREATE INDEX email_lifecycle_marketing_attempt_time
  ON email_lifecycle_queue(julianday(delivery_started_at), campaign_key)
  WHERE status = 'pending' AND delivery_started_at IS NOT NULL;

CREATE TABLE email_logs (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  email_type TEXT NOT NULL CHECK (email_type IN ('transactional', 'marketing')),
  template_name TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  provider_response TEXT CHECK (provider_response IS NULL OR json_valid(provider_response)),
  sent_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE INDEX email_logs_user_failure_time
  ON email_logs(user_id, sent_at DESC) WHERE status = 'failed';
CREATE INDEX email_lifecycle_events_time ON email_lifecycle_events(occurred_at);
