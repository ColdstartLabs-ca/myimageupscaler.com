CREATE TABLE email_lifecycle_holdout_ranks (
  release_day TEXT NOT NULL,
  queue_id TEXT NOT NULL REFERENCES email_lifecycle_queue(id) ON DELETE CASCADE,
  cohort_key TEXT NOT NULL,
  digest TEXT NOT NULL,
  PRIMARY KEY (release_day, queue_id)
) WITHOUT ROWID;

CREATE INDEX email_lifecycle_unranked_holdout ON email_lifecycle_queue(id)
  WHERE status = 'pending' AND recipient_value_decision = 'hold_experiment'
    AND recipient_value_holdout_released_at IS NULL;

CREATE INDEX email_lifecycle_released_holdout ON email_lifecycle_queue(recipient_value_holdout_released_at)
  WHERE recipient_value_holdout_released_at IS NOT NULL;
