INSERT INTO profiles (id, signup_country, created_at, updated_at)
VALUES
  ('79333333-3333-4333-8333-333333333333', 'US', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 hours'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('79444444-4444-4444-8444-444444444444', 'CA', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 hours'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
SELECT id, 'Synthetic scheduler',
  CASE id WHEN '79333333-3333-4333-8333-333333333333' THEN 'preview-lifecycle@example.test'
          ELSE 'preview-scheduler-recovery@example.test' END, 1, created_at, updated_at
FROM profiles WHERE id IN ('79333333-3333-4333-8333-333333333333', '79444444-4444-4444-8444-444444444444')
ON CONFLICT DO NOTHING;

INSERT INTO email_preferences (user_id, created_at, updated_at)
SELECT id, created_at, updated_at FROM profiles
WHERE id IN ('79333333-3333-4333-8333-333333333333', '79444444-4444-4444-8444-444444444444')
ON CONFLICT DO NOTHING;

INSERT INTO credit_balance_projection (user_id, seq, subscription, purchased)
VALUES ('79333333-3333-4333-8333-333333333333', 0, 5, 0), ('79444444-4444-4444-8444-444444444444', 0, 5, 0)
ON CONFLICT DO NOTHING;

INSERT INTO email_lifecycle_campaigns
  (id, key, name, category, template_name, email_type, preference_key, priority, sort_priority, created_at, updated_at)
VALUES
  ('preview-scheduler-welcome', 'signup-no-upload-2h', 'Preview activation', 'product_lifecycle',
   'lifecycle-welcome', 'marketing', 'product_updates', 'lifecycle', 80, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('preview-scheduler-checkout', 'checkout-abandoned-24h', 'Preview checkout', 'revenue_recovery',
   'checkout-recovery', 'marketing', 'marketing_emails', 'revenue_critical', 100, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT DO NOTHING;

INSERT INTO revenue_recovery_intents
  (id, user_id, audience_key, source, status, context, first_seen_at, last_seen_at, created_at, updated_at, identity_verified_at, consent_basis, expires_at)
SELECT 'preview-scheduler-intent', id, 'checkout_abandoner', 'fixture', 'active', '{"fixture":true}',
  created_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-25 hours'), created_at, updated_at, created_at,
  'email_preferences.marketing_emails', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+5 days')
FROM profiles WHERE id = '79444444-4444-4444-8444-444444444444'
ON CONFLICT DO NOTHING;
