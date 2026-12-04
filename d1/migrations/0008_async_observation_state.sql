ALTER TABLE processing_credit_reservations ADD COLUMN observation_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE processing_credit_reservations ADD COLUMN provider_completed_at TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN delivery_deadline_at TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN output_staged_at TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN terminal_at TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN failure_code TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN batch_slot_released_at TEXT;
ALTER TABLE processing_credit_reservations ADD COLUMN provider_health_recorded_at TEXT;
