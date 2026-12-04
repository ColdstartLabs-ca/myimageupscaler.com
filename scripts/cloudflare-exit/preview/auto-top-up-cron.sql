INSERT INTO repeat_purchase_rollout (id, auto_top_up_enabled, auto_top_up_percent)
VALUES (1, 1, 0) ON CONFLICT(id) DO NOTHING;

INSERT INTO profiles (id, role, stripe_customer_id, created_at, updated_at)
VALUES ('2e154c28-1d6e-49a9-9d35-034989af8545','admin','cus_preview_refill_cron',
  '2026-12-04T08:00:00.000Z','2026-12-04T08:00:00.000Z') ON CONFLICT(id) DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
VALUES ('2e154c28-1d6e-49a9-9d35-034989af8545','Preview cron refill','preview-refill-cron@example.test',
  1,1796371200000,1796371200000) ON CONFLICT(id) DO NOTHING;

INSERT INTO auto_top_up_settings (
  user_id, enabled, threshold_credits, pack_key, stripe_price_id, stripe_customer_id,
  stripe_payment_method_id, consent_version, consented_at
) VALUES (
  '2e154c28-1d6e-49a9-9d35-034989af8545',1,3,'small','price_preview_credit_pack_small',
  'cus_preview_refill_cron','pm_preview_refill_cron','3d635ece-857a-4f62-b22b-8bd9dcc940d7',
  '2026-12-04T08:00:00.000Z'
) ON CONFLICT(user_id) DO NOTHING;
