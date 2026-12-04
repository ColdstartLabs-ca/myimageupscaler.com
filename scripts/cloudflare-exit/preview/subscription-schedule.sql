INSERT INTO profiles (id, stripe_customer_id, subscription_status, subscription_tier, created_at, updated_at)
VALUES ('2954c9f9-a19d-4752-ba0a-c8ce2e4e186c','cus_preview_schedule_complete','active','pro',
  '2026-11-04T08:00:00.000Z','2026-12-04T08:00:00.000Z') ON CONFLICT(id) DO NOTHING;

INSERT INTO subscriptions (
  id,user_id,status,price_id,current_period_start,current_period_end,scheduled_price_id,
  scheduled_change_date,created_at,updated_at
) VALUES (
  'sub_preview_schedule_complete','2954c9f9-a19d-4752-ba0a-c8ce2e4e186c','active',
  'price_preview_pro_monthly','2026-12-04T08:00:00.000Z','2027-01-04T08:00:00.000Z',
  'price_preview_hobby_monthly','2026-12-04T08:00:00.000Z',
  '2026-11-04T08:00:00.000Z','2026-12-04T08:00:00.000Z'
) ON CONFLICT(id) DO NOTHING;
