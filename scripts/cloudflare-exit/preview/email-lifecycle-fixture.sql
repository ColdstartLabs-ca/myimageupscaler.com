INSERT INTO profiles (id, created_at, updated_at)
VALUES ('67333333-3333-4333-8333-333333333333', '2026-12-04T04:00:00.000Z',
        '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO email_lifecycle_campaigns
  (id, key, name, category, template_name, email_type, preference_key, priority, created_at, updated_at)
VALUES
  ('preview-lifecycle-due', 'preview-lifecycle-due', 'Preview delivery', 'test', 'welcome',
   'transactional', NULL, 'transactional', '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z'),
  ('preview-lifecycle-suppressed', 'preview-lifecycle-suppressed', 'Preview suppression', 'test',
   'feature-reminder', 'marketing', 'marketing_emails', 'education',
   '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO email_lifecycle_queue (
  id, campaign_key, user_id, recipient_email, scheduled_for, template_data, created_at, updated_at
)
VALUES ('preview-lifecycle-due-row', 'preview-lifecycle-due', '67333333-3333-4333-8333-333333333333',
        'preview-lifecycle@example.test', '2026-12-04T04:00:00.000Z', '{"userName":"Preview lifecycle"}',
        '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO email_lifecycle_queue (
  id, campaign_key, user_id, recipient_email, scheduled_for, created_at, updated_at,
  recipient_value_band, recipient_value_decision, recipient_value_policy_version
)
VALUES ('preview-lifecycle-suppressed-row', 'preview-lifecycle-suppressed', '66333333-3333-4333-8333-333333333333',
        'preview-prefs@example.test', '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z',
        '2026-12-04T04:00:00.000Z', 'high', 'keep_high', 'v1')
ON CONFLICT(id) DO NOTHING;

INSERT INTO email_lifecycle_queue (
  id, campaign_key, user_id, recipient_email, scheduled_for, created_at, updated_at,
  processing_claim_id, processing_claimed_at, delivery_started_at
)
VALUES ('preview-lifecycle-ambiguous-row', 'preview-lifecycle-due', NULL,
        'preview-lifecycle@example.test', '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z',
        '2026-12-04T04:00:00.000Z', 'preview-interrupted-claim', '2026-12-04T04:00:00.000Z',
        '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;
