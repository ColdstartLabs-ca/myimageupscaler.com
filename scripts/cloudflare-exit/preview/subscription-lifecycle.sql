INSERT INTO profiles (id,stripe_customer_id,subscription_status,subscription_tier,created_at,updated_at)
VALUES
 ('8ed443b1-f31c-45f0-b7ae-962e860c244e','cus_preview_lifecycle_created',NULL,NULL,'2026-12-04T08:00:00Z','2026-12-04T08:00:00Z'),
 ('b83e3b96-06f1-4335-8d37-abaf6094b8c8','cus_preview_lifecycle_upgrade','active','hobby','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z'),
 ('2eec3c55-8c49-40a0-9f56-c56c6ff6e8fd','cus_preview_lifecycle_failure','active','hobby','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscriptions (id,user_id,status,price_id,current_period_start,current_period_end,created_at,updated_at)
VALUES
 ('sub_preview_lifecycle_upgrade','b83e3b96-06f1-4335-8d37-abaf6094b8c8','active','price_preview_hobby_monthly',
  '2026-12-04T08:00:00Z','2027-01-04T08:00:00Z','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z'),
 ('sub_preview_lifecycle_failure','2eec3c55-8c49-40a0-9f56-c56c6ff6e8fd','active','price_preview_hobby_monthly',
  '2026-12-04T08:00:00Z','2027-01-04T08:00:00Z','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt)
VALUES ('b83e3b96-06f1-4335-8d37-abaf6094b8c8','Preview lifecycle upgrade',
  'preview-subscription-lifecycle-upgrade@example.test',1,1796371200000,1796371200000)
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscription_retention_events(id,event_key,subscription_id,user_id,event_type,variant)
VALUES ('6c80561e-3bda-4f56-a004-f35a9819f3e9','preview-lifecycle-billing-error','sub_preview_lifecycle_failure',
  '2eec3c55-8c49-40a0-9f56-c56c6ff6e8fd','holdout_assigned','holdout')
ON CONFLICT(event_key) DO NOTHING;
