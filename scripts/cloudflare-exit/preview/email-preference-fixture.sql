INSERT INTO profiles (id, created_at, updated_at)
VALUES ('66333333-3333-4333-8333-333333333333', '2026-12-04T04:00:00.000Z',
        '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
VALUES ('66333333-3333-4333-8333-333333333333', 'Preview email preferences',
        'preview-prefs@example.test', 1, '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO email_lifecycle_campaigns
  (id, key, name, category, template_name, email_type, preference_key, enabled, created_at, updated_at)
VALUES ('preview-pref-campaign', 'preview-pref-campaign', 'Preview campaign', 'marketing',
        'feature-reminder', 'marketing', 'marketing_emails', 0,
        '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO email_lifecycle_queue
  (id, campaign_key, user_id, recipient_email, scheduled_for, status, created_at, updated_at)
VALUES
  ('preview-pref-owner-pending', 'preview-pref-campaign', '66333333-3333-4333-8333-333333333333',
   'preview-prefs@example.test', '2099-12-04T04:00:00.000Z', 'pending',
   '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z'),
  ('preview-pref-neighbor-pending', 'preview-pref-campaign', '62333333-3333-4333-8333-333333333333',
   'preview-signup-paywalled@example.test', '2099-12-04T04:00:00.000Z', 'pending',
   '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z'),
  ('preview-pref-owner-sent', 'preview-pref-campaign', '66333333-3333-4333-8333-333333333333',
   'preview-prefs@example.test', '2026-12-04T04:00:00.000Z', 'sent',
   '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;
