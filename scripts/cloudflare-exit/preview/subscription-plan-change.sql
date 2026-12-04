INSERT INTO profiles(id,stripe_customer_id,subscription_status,subscription_tier,created_at,updated_at)
VALUES
 ('34167593-fff6-4792-9df1-91123f9afbd0','cus_preview_change_downgrade','active','pro','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z'),
 ('c17137bf-5a10-46ad-8a24-6528523996d3','cus_preview_change_upgrade','active','hobby','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscriptions(id,user_id,status,price_id,current_period_start,current_period_end,created_at,updated_at)
VALUES
 ('sub_preview_change_downgrade','34167593-fff6-4792-9df1-91123f9afbd0','active','price_preview_pro_monthly','2026-12-04T08:00:00Z','2027-01-04T08:00:00Z','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z'),
 ('sub_preview_change_upgrade','c17137bf-5a10-46ad-8a24-6528523996d3','active','price_preview_hobby_monthly','2026-12-04T08:00:00Z','2027-01-04T08:00:00Z','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt)
VALUES
 ('34167593-fff6-4792-9df1-91123f9afbd0','Preview downgrade','preview-change-downgrade@example.test',1,1796371200000,1796371200000),
 ('c17137bf-5a10-46ad-8a24-6528523996d3','Preview upgrade','preview-change-upgrade@example.test',1,1796371200000,1796371200000)
ON CONFLICT(id) DO NOTHING;
