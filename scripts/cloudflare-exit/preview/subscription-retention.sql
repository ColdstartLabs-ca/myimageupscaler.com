INSERT INTO profiles(id,stripe_customer_id,subscription_status,subscription_tier,created_at,updated_at)
VALUES
 ('187278d3-8695-46d1-8d34-bce2ff95def2','cus_preview_change_retention','active','pro','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z'),
 ('d4202ca2-b1b2-4359-acbd-cd69d6432801','cus_preview_retention_holdout','active','pro','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;


INSERT INTO subscriptions(id,user_id,status,price_id,current_period_start,current_period_end,created_at,updated_at)
VALUES
 ('sub_preview_change_retention','187278d3-8695-46d1-8d34-bce2ff95def2','active','price_preview_pro_monthly','2026-12-04T08:00:00Z','2027-01-04T08:00:00Z','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z'),
 ('sub_preview_retention_holdout','d4202ca2-b1b2-4359-acbd-cd69d6432801','active','price_preview_pro_monthly','2026-12-04T08:00:00Z','2027-01-04T08:00:00Z','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;


INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt)
VALUES
 ('187278d3-8695-46d1-8d34-bce2ff95def2','Preview retention','preview-change-retention@example.test',1,1796371200000,1796371200000),
 ('d4202ca2-b1b2-4359-acbd-cd69d6432801','Preview holdout','preview-retention-holdout@example.test',1,1796371200000,1796371200000)
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscription_retention_rollout (id,enabled,treatment_percent)
VALUES (1,1,100)
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscription_retention_events(id,event_key,subscription_id,user_id,event_type,variant)
VALUES ('7885bcb7-653a-4820-b53f-dea23fcd011a','holdout:sub_preview_retention_holdout',
  'sub_preview_retention_holdout','d4202ca2-b1b2-4359-acbd-cd69d6432801','holdout_assigned','holdout')
ON CONFLICT(event_key) DO NOTHING;
