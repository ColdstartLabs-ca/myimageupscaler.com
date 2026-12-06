ALTER TABLE processing_credit_reservations ADD COLUMN execution_mode TEXT
  CHECK (execution_mode = 'replicate_async_v1');
ALTER TABLE processing_credit_reservations ADD COLUMN request_fingerprint TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN input_storage_path TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN resolved_provider TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN resolved_model TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN quality_tier TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN result_context TEXT
  CHECK (result_context IS NULL OR json_valid(result_context));
ALTER TABLE processing_credit_reservations ADD COLUMN attempt_id TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN attempt_started_at TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN provider_phase TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN next_observation_at TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN execution_deadline_at TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN batch_window_start TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN async_delivery_token TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN delivery_token_hash TEXT;
