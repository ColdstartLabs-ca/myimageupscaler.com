INSERT INTO profiles (id, subscription_status, subscription_tier, created_at, updated_at)
VALUES
  ('66666666-6666-4666-8666-666666666666', NULL, NULL, '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z'),
  ('77777777-7777-4777-8777-777777777777', 'trialing', 'preview', '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO profiles (id, signup_country, region_tier, created_at, updated_at)
VALUES ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'CA', 'standard',
        '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO free_credit_grants (
  id, user_id, identity_hash, network_hash, granted_credits, created_at, decision_reason, policy_version
)
VALUES (
  '33333333-3333-4333-8333-333333333333', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  0, '2026-12-04T04:00:00.000Z', 'preview_fixture', 'preview'
)
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
VALUES
  ('66666666-6666-4666-8666-666666666666', 'Preview legacy owner', 'preview@example.test', 1, '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z'),
  ('77777777-7777-4777-8777-777777777777', 'Preview legacy alternate', 'preview-alt@example.test', 1, '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z'),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'Preview output owner', 'preview-output@example.test', 1, '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscriptions (
  id, user_id, status, price_id, current_period_start, current_period_end, trial_end,
  cancel_at_period_end, created_at, updated_at
)
VALUES (
  'sub_preview_trial', '77777777-7777-4777-8777-777777777777', 'trialing', 'price_preview_trial',
  '2026-12-04T04:00:00.000Z', '2027-01-04T04:00:00.000Z', '2027-01-04T04:00:00.000Z', 1,
  '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z'
) ON CONFLICT(id) DO NOTHING;
