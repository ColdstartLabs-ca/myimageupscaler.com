INSERT INTO profiles (id,stripe_customer_id,subscription_status,subscription_tier,created_at,updated_at)
VALUES
 ('d401bc0e-d0c4-4534-911c-a72a8187c84a','cus_preview_reconciliation_drift','past_due','pro','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z'),
 ('14a2b3d5-6f34-40ea-8178-8e25ad5aa3f1','cus_preview_reconciliation_missing','active','hobby','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z'),
 ('dc52f4b1-3fce-49c8-8f6b-e500eaa115cc','cus_preview_reconciliation_new',NULL,NULL,'2026-11-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscriptions (id,user_id,status,price_id,current_period_start,current_period_end,created_at,updated_at)
VALUES
 ('sub_preview_reconciliation_drift','d401bc0e-d0c4-4534-911c-a72a8187c84a','past_due','price_preview_pro_monthly',
  '2026-11-04T08:00:00Z','2026-12-01T08:00:00Z','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z'),
 ('sub_preview_reconciliation_missing','14a2b3d5-6f34-40ea-8178-8e25ad5aa3f1','active','price_preview_hobby_monthly',
  '2026-11-04T08:00:00Z','2026-12-01T08:00:00Z','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;
