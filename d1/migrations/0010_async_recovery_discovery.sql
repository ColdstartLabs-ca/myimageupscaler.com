ALTER TABLE processing_credit_reservations ADD COLUMN recovery_count INTEGER NOT NULL DEFAULT 0
  CHECK (recovery_count IN (0, 1));
ALTER TABLE processing_credit_reservations ADD COLUMN recovery_state TEXT
  CHECK (recovery_state IN ('queued', 'submitting'));
ALTER TABLE processing_credit_reservations ADD COLUMN attempt_history TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(attempt_history));
ALTER TABLE processing_credit_reservations ADD COLUMN terminal_effects_claimed_at TEXT;

CREATE INDEX async_reservations_owner_idx ON processing_credit_reservations(user_id, created_at DESC, job_id DESC)
  WHERE execution_mode = 'replicate_async_v1' AND status IN ('processing', 'completed');
CREATE INDEX async_reservations_due_idx ON processing_credit_reservations(next_observation_at, job_id)
  WHERE execution_mode = 'replicate_async_v1' AND status = 'processing';
