INSERT INTO profiles (id, stripe_customer_id, created_at, updated_at) VALUES
  ('2cc4191e-ef0d-47ca-b927-1281ee286ae6', 'cus_preview_top_up_paid',
   '2026-12-04T08:00:00.000Z','2026-12-04T08:00:00.000Z'),
  ('9ac4da2f-e299-4597-8ad4-571f6b5fc792', 'cus_preview_top_up_declined',
   '2026-12-04T08:00:00.000Z','2026-12-04T08:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES
  ('2cc4191e-ef0d-47ca-b927-1281ee286ae6','Preview paid refill','preview-refill-paid@example.test',1,1796371200000,1796371200000),
  ('9ac4da2f-e299-4597-8ad4-571f6b5fc792','Preview declined refill','preview-refill-declined@example.test',1,1796371200000,1796371200000)
ON CONFLICT(id) DO NOTHING;

INSERT INTO auto_top_up_settings (
  user_id, enabled, threshold_credits, pack_key, stripe_price_id, stripe_customer_id, stripe_payment_method_id,
  consent_version, consented_at, charge_claim_id, charge_claimed_at, consecutive_failures
) VALUES
  ('2cc4191e-ef0d-47ca-b927-1281ee286ae6',1,3,'small','price_preview_credit_pack_small','cus_preview_top_up_paid',
   'pm_preview_top_up_paid','c621e529-9a06-4859-80f8-c77922b20d0d','2026-12-04T08:00:00.000Z',
   'af659150-4181-454f-90da-a17a740a08d0','2026-12-04T08:00:00.000Z',0),
  ('9ac4da2f-e299-4597-8ad4-571f6b5fc792',1,3,'small','price_preview_credit_pack_small','cus_preview_top_up_declined',
   'pm_preview_top_up_declined','40d72718-eaf4-4d4e-a5af-10c734f84e96','2026-12-04T08:00:00.000Z',
   '30b68c59-dbfe-436d-aae7-789947d318a1','2026-12-04T08:00:00.000Z',2)
ON CONFLICT(user_id) DO NOTHING;

INSERT INTO auto_top_up_attempts (
  id,user_id,idempotency_key,starting_balance,status,stripe_payment_intent_id,amount_cents,currency,pack_key,credits,stripe_customer_id
) VALUES
  ('af659150-4181-454f-90da-a17a740a08d0','2cc4191e-ef0d-47ca-b927-1281ee286ae6','preview-off-session-success',
   1,'payment_pending','pi_preview_top_up_paid',499,'usd','small',50,'cus_preview_top_up_paid'),
  ('30b68c59-dbfe-436d-aae7-789947d318a1','9ac4da2f-e299-4597-8ad4-571f6b5fc792','preview-off-session-declined',
   1,'payment_pending','pi_preview_top_up_declined',499,'usd','small',50,'cus_preview_top_up_declined')
ON CONFLICT(id) DO NOTHING;
