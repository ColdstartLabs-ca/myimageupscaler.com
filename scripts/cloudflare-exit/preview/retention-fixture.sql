INSERT INTO email_lifecycle_campaigns
  (id, key, name, category, template_name, email_type, enabled, created_at, updated_at)
VALUES ('retention-campaign', 'retention-preview', 'Retention fixture', 'fixture', 'unused-credits', 'marketing', 0, '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z');

INSERT INTO email_lifecycle_queue
  (id, campaign_key, recipient_email, scheduled_for, created_at, updated_at, status, sent_at, recipient_value_decision)
VALUES
  ('retention-removable', 'retention-preview', 'preview-retention@example.test', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', 'cancelled', NULL, NULL),
  ('retention-pending', 'retention-preview', 'preview-retention@example.test', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', 'pending', NULL, NULL),
  ('retention-sent', 'retention-preview', 'preview-retention@example.test', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', 'failed', '2001-01-01T00:00:00Z', NULL),
  ('retention-audit', 'retention-preview', 'preview-retention@example.test', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', 'failed', NULL, NULL),
  ('retention-holdout', 'retention-preview', 'preview-retention@example.test', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', 'failed', NULL, 'hold_experiment'),
  ('retention-attribution', 'retention-preview', 'preview-retention@example.test', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', 'failed', NULL, NULL);

INSERT INTO email_queue_pruning_runs (id, policy_version, mode, queue_snapshot_at, candidate_count, candidate_checksum, created_at)
VALUES ('retention-audit-run', 'preview', 'applied', '2001-01-01T00:00:00Z', 1, 'preview', '2001-01-01T00:00:00Z');

INSERT INTO email_queue_pruning_run_items
  (id, run_id, queue_id, queue_updated_at, recipient_value_score, recipient_value_band, recipient_value_decision, recipient_value_policy_version, created_at)
VALUES ('retention-audit-item', 'retention-audit-run', 'retention-audit', '2001-01-01T00:00:00Z', 0, 'cancel', 'cancel', 'preview', '2001-01-01T00:00:00Z');

INSERT INTO email_lifecycle_events (id, queue_id, event_type, occurred_at)
VALUES
  ('retention-click', 'retention-attribution', 'clicked', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')),
  ('retention-old-suppression', NULL, 'suppressed_frequency_cap', '2001-01-01T00:00:00Z'),
  ('retention-recent-suppression', NULL, 'suppressed_preference', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT INTO webhook_events (id, event_id, event_type, status, payload, created_at)
VALUES
  ('retention-webhook-terminal', 'evt_preview_retention_terminal', 'checkout.session.completed', 'completed', '{}', '2001-01-01T00:00:00Z'),
  ('retention-webhook-retry', 'evt_preview_retention_retry', 'checkout.session.completed', 'failed', '{}', '2001-01-01T00:00:00Z');

INSERT INTO sync_runs (id, job_type, status, created_at)
VALUES
  ('retention-sync-completed', 'expiration_check', 'completed', '2001-01-01T00:00:00Z'),
  ('retention-sync-failed', 'full_reconciliation', 'failed', '2001-01-01T00:00:00Z'),
  ('retention-sync-running', 'webhook_recovery', 'running', '2001-01-01T00:00:00Z'),
  ('retention-sync-recent', 'webhook_recovery', 'completed', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
