INSERT INTO profiles (id, stripe_customer_id, subscription_status, subscription_tier, created_at, updated_at)
VALUES ('d85c0cf4-daaf-45d6-8737-8ce21b79ac18','cus_preview_sub_renewal','active','pro',
  '2026-11-04T08:00:00.000Z','2026-12-04T08:00:00.000Z') ON CONFLICT(id) DO NOTHING;

INSERT INTO subscriptions (
  id,user_id,status,price_id,current_period_start,current_period_end,created_at,updated_at
) VALUES (
  'sub_preview_sub_renewal','d85c0cf4-daaf-45d6-8737-8ce21b79ac18','active','price_preview_pro_monthly',
  '2026-12-04T08:00:00.000Z','2027-01-04T08:00:00.000Z',
  '2026-11-04T08:00:00.000Z','2026-12-04T08:00:00.000Z'
) ON CONFLICT(id) DO NOTHING;

INSERT INTO subscription_retention_events (id,event_key,subscription_id,user_id,event_type,variant,occurred_at)
VALUES ('90eba0b4-2258-4c02-941b-0f3f10c84888','preview-renewal-treatment','sub_preview_sub_renewal',
  'd85c0cf4-daaf-45d6-8737-8ce21b79ac18','offer_shown','treatment','2026-12-01T08:00:00.000Z')
ON CONFLICT(event_key) DO NOTHING;
