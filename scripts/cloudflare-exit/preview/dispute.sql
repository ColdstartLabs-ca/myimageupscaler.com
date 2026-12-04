INSERT INTO profiles(id,stripe_customer_id,subscription_status,subscription_tier,created_at,updated_at)
VALUES
 ('51cb9b50-91b9-49c5-8d8a-01f74548ae26','cus_preview_dispute','active','pro','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z'),
 ('313097e8-9362-4830-8611-4b0cc755c4c2','cus_preview_retention_state','active','pro','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscriptions(id,user_id,status,price_id,current_period_start,current_period_end,created_at,updated_at)
VALUES
 ('sub_preview_dispute','51cb9b50-91b9-49c5-8d8a-01f74548ae26','active','price_preview_pro_monthly','2026-12-04T08:00:00Z','2027-01-04T08:00:00Z','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z'),
 ('sub_preview_retention_state','313097e8-9362-4830-8611-4b0cc755c4c2','active','price_preview_pro_monthly','2026-12-04T08:00:00Z','2027-01-04T08:00:00Z','2026-11-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO email_lifecycle_campaigns(id,key,name,category,template_name,email_type,created_at,updated_at)
VALUES ('preview-retention-state-campaign','cancelled-period-ending','Preview cancelled','lifecycle','preview-cancelled','marketing',
  '2026-12-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(key) DO NOTHING;

INSERT INTO email_lifecycle_queue(id,campaign_key,user_id,recipient_email,scheduled_for,created_at,updated_at)
VALUES ('preview-retention-mail-before','cancelled-period-ending','313097e8-9362-4830-8611-4b0cc755c4c2','preview-retention-state@example.test',
  '2026-12-04T08:00:00Z','2026-12-04T08:00:00Z','2026-12-04T08:00:00Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO subscription_retention_events(id,event_key,subscription_id,user_id,event_type,variant,amount_cents)
VALUES
 ('49a5fdab-bd21-461c-8e50-4b4564e6b703','invoice_paid:in_preview_dispute','sub_preview_dispute',
  '51cb9b50-91b9-49c5-8d8a-01f74548ae26','invoice_paid','treatment',4900),
 ('16d9538b-3b2c-47d9-83d3-7a746cd053fa','shown:sub_preview_retention_state','sub_preview_retention_state',
  '313097e8-9362-4830-8611-4b0cc755c4c2','offer_shown','treatment',NULL),
 ('03f8d96f-17d7-40ea-8f62-05b396593e67','accepted:sub_preview_retention_state:price_preview_hobby_monthly','sub_preview_retention_state',
  '313097e8-9362-4830-8611-4b0cc755c4c2','offer_accepted','treatment',NULL)
ON CONFLICT(event_key) DO NOTHING;

UPDATE subscriptions SET cancel_at_period_end=1
WHERE id='sub_preview_retention_state' AND user_id='313097e8-9362-4830-8611-4b0cc755c4c2' AND cancel_at_period_end=0;

INSERT INTO email_lifecycle_queue(id,campaign_key,user_id,recipient_email,scheduled_for,created_at,updated_at)
VALUES ('preview-retention-mail-after','cancelled-period-ending','313097e8-9362-4830-8611-4b0cc755c4c2','preview-retention-state@example.test',
  '2026-12-04T08:01:00Z','2026-12-04T08:01:00Z','2026-12-04T08:01:00Z')
ON CONFLICT(id) DO NOTHING;
