INSERT INTO profiles (id, subscription_status, subscription_tier, created_at, updated_at)
VALUES ('45293f80-f9db-4be5-a206-76e0dae31c9a','active','pro',
  '2026-12-04T08:00:00.000Z','2026-12-04T08:00:00.000Z') ON CONFLICT(id) DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
VALUES ('45293f80-f9db-4be5-a206-76e0dae31c9a','Preview subscription deletion',
  'preview-subscription-delete@example.test',1,1796371200000,1796371200000)
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscriptions (
  id,user_id,status,price_id,current_period_start,current_period_end,cancel_at_period_end,
  cancellation_reason,scheduled_price_id,scheduled_change_date,created_at,updated_at
) VALUES (
  'sub_preview_subscription_delete','45293f80-f9db-4be5-a206-76e0dae31c9a','active',
  'price_preview_subscription_pro','2026-11-04T08:00:00.000Z','2026-12-04T08:00:00.000Z',1,
  'Too expensive','price_preview_subscription_starter','2026-12-04T08:00:00.000Z',
  '2026-11-04T08:00:00.000Z','2026-12-03T08:00:00.000Z'
) ON CONFLICT(id) DO NOTHING;
