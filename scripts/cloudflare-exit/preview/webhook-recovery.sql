INSERT INTO webhook_events (
  id, event_id, event_type, status, created_at, updated_at, retry_count, recoverable
) VALUES
  ('preview_recovery_handled', 'evt_preview_recovery_handled', 'payment_intent.succeeded',
    'processing', datetime('now', '-22 minutes'), datetime('now', '-22 minutes'), 0, 1),
  ('preview_recovery_missing', 'evt_preview_recovery_missing', 'checkout.session.expired',
    'failed', datetime('now', '-21 minutes'), datetime('now', '-21 minutes'), 0, 1),
  ('preview_recovery_transient', 'evt_preview_recovery_transient', 'payment_intent.succeeded',
    'failed', datetime('now', '-20 minutes'), datetime('now', '-20 minutes'), 0, 1),
  ('preview_recovery_mismatch', 'evt_preview_recovery_mismatch', 'payment_intent.succeeded',
    'failed', datetime('now', '-19 minutes'), datetime('now', '-19 minutes'), 2, 1),
  ('preview_recovery_live', 'evt_preview_recovery_live', 'payment_intent.succeeded',
    'processing', datetime('now'), datetime('now'), 0, 1)
ON CONFLICT(event_id) DO NOTHING;
