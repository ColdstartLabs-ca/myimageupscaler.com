INSERT INTO profiles(id,stripe_customer_id,subscription_status,subscription_tier,created_at,updated_at)
VALUES ('9de0ff2c-5199-46f8-96b6-b97c76cad61a','cus_preview_account_delete','active','pro','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscriptions(id,user_id,status,price_id,current_period_start,current_period_end,created_at,updated_at)
VALUES ('sub_preview_account_delete','9de0ff2c-5199-46f8-96b6-b97c76cad61a','active','price_preview_pro_monthly',
  '2026-12-04T08:00:00Z','2027-01-04T08:00:00Z','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt)
VALUES ('9de0ff2c-5199-46f8-96b6-b97c76cad61a','Preview account deletion','preview-delete-account@example.test',1,1796371200000,1796371200000)
ON CONFLICT(id) DO NOTHING;
