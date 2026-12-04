INSERT OR IGNORE INTO profiles
  (id, stripe_customer_id, subscription_status, subscription_tier, created_at, updated_at)
VALUES
  ('70333333-3333-4333-8333-333333333333', 'cus_preview_expiration_renewed', 'active', 'pro', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
  ('71333333-3333-4333-8333-333333333333', 'cus_preview_expiration_missing', 'active', 'pro', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
  ('72333333-3333-4333-8333-333333333333', 'cus_preview_expiration_wrong_customer', 'active', 'pro', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z');

INSERT OR IGNORE INTO subscriptions
  (id, user_id, status, price_id, current_period_start, current_period_end, created_at, updated_at)
VALUES
  ('sub_preview_expiration_renewed', '70333333-3333-4333-8333-333333333333', 'active', 'price_preview_pro_monthly', '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
  ('sub_preview_expiration_missing', '71333333-3333-4333-8333-333333333333', 'active', 'price_preview_pro_monthly', '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
  ('sub_preview_expiration_wrong_customer', '72333333-3333-4333-8333-333333333333', 'active', 'price_preview_pro_monthly', '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z');
