INSERT INTO profiles (id, subscription_status, subscription_tier, created_at, updated_at)
VALUES
  ('66666666-6666-4666-8666-666666666666', NULL, NULL, '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z'),
  ('77777777-7777-4777-8777-777777777777', 'trialing', 'preview', '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

UPDATE profiles SET stripe_customer_id = 'cus_preview_portal_alt'
WHERE id = '77777777-7777-4777-8777-777777777777';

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


INSERT INTO free_credit_grants (
  id, user_id, identity_hash, network_hash, granted_credits, created_at, decision_reason, policy_version
)
VALUES (
  '33333333-3333-4333-8333-333333333334', '66666666-6666-4666-8666-666666666666',
  'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
  'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
  0, '2026-12-04T04:00:00.000Z', 'preview_fixture', 'preview'
)
ON CONFLICT(id) DO NOTHING;

INSERT INTO profiles (id, signup_country, region_tier, created_at, updated_at)
VALUES
  ('61333333-3333-4333-8333-333333333333', 'US', 'standard',
   strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('62333333-3333-4333-8333-333333333333', 'NG', 'paywalled',
   strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
VALUES
  ('61333333-3333-4333-8333-333333333333', 'Preview signup', 'preview-signup@example.test', 1,
   strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('62333333-3333-4333-8333-333333333333', 'Preview signup paywalled', 'preview-signup-paywalled@example.test', 1,
   strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(id) DO NOTHING;


INSERT INTO profiles (id, role, subscription_status, subscription_tier, created_at, updated_at)
VALUES
  ('63333333-3333-4333-8333-333333333333', 'admin', 'active', 'hobby',
   '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
VALUES
  ('63333333-3333-4333-8333-333333333333', 'Preview account admin', 'preview-admin@example.test',
   1, '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO profiles (id, created_at, updated_at)
VALUES ('64333333-3333-4333-8333-333333333333', '2026-12-04T04:00:00.000Z',
        '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
VALUES ('64333333-3333-4333-8333-333333333333', 'Preview password recovery',
        'preview-reset@example.test', 1, '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO profiles (id, created_at, updated_at)
VALUES ('65333333-3333-4333-8333-333333333333', '2026-12-04T04:00:00.000Z',
        '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
VALUES ('65333333-3333-4333-8333-333333333333', 'Preview engagement discount',
        'preview-discount@example.test', 1, '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO profiles (id, created_at, updated_at)
VALUES ('68333333-3333-4333-8333-333333333333', '2026-12-04T04:00:00.000Z',
        '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
VALUES ('68333333-3333-4333-8333-333333333333', 'Preview credit adjustment',
        'preview-adjustment@example.test', 1, '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO profiles (id, stripe_customer_id, subscription_status, subscription_tier, created_at, updated_at)
VALUES ('69333333-3333-4333-8333-333333333333', 'cus_preview_plan_change', 'active', 'pro',
        '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
VALUES ('69333333-3333-4333-8333-333333333333', 'Preview scheduled change',
        'preview-plan-change@example.test', 1, '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscriptions (id, user_id, status, price_id, current_period_start, current_period_end,
                           scheduled_price_id, scheduled_change_date, created_at, updated_at)
VALUES ('sub_preview_plan_change', '69333333-3333-4333-8333-333333333333', 'active',
        'price_preview_pro_monthly', strftime('%Y-%m-%dT%H:%M:%fZ', 1797408000, 'unixepoch'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 1800000000, 'unixepoch'), 'price_preview_hobby_monthly',
        strftime('%Y-%m-%dT%H:%M:%fZ', 1800000000, 'unixepoch'), '2026-12-04T04:00:00.000Z',
        '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO profiles (id, stripe_customer_id, subscription_status, subscription_tier, created_at, updated_at)
VALUES ('77333333-3333-4333-8333-333333333333', 'cus_preview_cancel_plan', 'active', 'pro',
        '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
VALUES ('77333333-3333-4333-8333-333333333333', 'Preview subscription cancellation',
        'preview-cancel-plan@example.test', 1, '2026-12-04T04:00:00.000Z', '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscriptions (id, user_id, status, price_id, current_period_start, current_period_end,
                           scheduled_price_id, scheduled_change_date, created_at, updated_at)
VALUES ('sub_preview_cancel_plan', '77333333-3333-4333-8333-333333333333', 'active',
        'price_preview_pro_monthly', strftime('%Y-%m-%dT%H:%M:%fZ', 1797408000, 'unixepoch'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 1800000000, 'unixepoch'), 'price_preview_hobby_monthly',
        strftime('%Y-%m-%dT%H:%M:%fZ', 1800000000, 'unixepoch'), '2026-12-04T04:00:00.000Z',
        '2026-12-04T04:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO credit_balance_projection (user_id, seq, subscription, purchased)
VALUES ('77333333-3333-4333-8333-333333333333', 0, 20, 5)
ON CONFLICT(user_id) DO NOTHING;
