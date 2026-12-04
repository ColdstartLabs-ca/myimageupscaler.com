INSERT OR IGNORE INTO profiles
  (id, stripe_customer_id, role, created_at, updated_at)
VALUES ('76333333-3333-4333-8333-333333333333', 'cus_preview_auto_top_up', 'admin',
  '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z');

INSERT OR IGNORE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
VALUES ('76333333-3333-4333-8333-333333333333', 'Preview auto top-up',
  'preview-auto-top-up@example.test', 1, 1793491200000, 1793491200000);

INSERT OR IGNORE INTO auto_top_up_settings
  (user_id, enabled, threshold_credits, pack_key, stripe_price_id, stripe_customer_id,
   stripe_payment_method_id, consent_version, consented_at, charge_claim_id, charge_claimed_at)
VALUES ('76333333-3333-4333-8333-333333333333', 1, 3, 'small', 'price_preview_credit_pack_small',
  'cus_preview_auto_top_up', 'pm_preview_auto_top_up', '248e2482-dbcc-41a2-9bd3-356074aeefb3',
  '2026-11-01T00:00:00.000Z', '19c61be0-2945-4e51-9b36-e3ad64737cf7', '2026-12-04T04:00:00.000Z');

INSERT OR IGNORE INTO auto_top_up_attempts
  (id, user_id, idempotency_key, starting_balance, status, stripe_payment_intent_id,
   amount_cents, currency, pack_key, credits)
VALUES ('19c61be0-2945-4e51-9b36-e3ad64737cf7', '76333333-3333-4333-8333-333333333333',
  'preview-auto-top-up-disable', 1, 'payment_pending', 'pi_preview_auto_top_up', 499, 'usd', 'small', 50);

INSERT OR IGNORE INTO auto_top_up_checkout_consents
  (consent_version, user_id, checkout_session_id, threshold_credits,
   pack_key, stripe_price_id, stripe_customer_id, consented_at)
VALUES ('8d8efe80-5912-4269-acdd-584969192a19', '76333333-3333-4333-8333-333333333333',
  'cs_test_preview_auto_top_up_pending', 4, 'small', 'price_preview_credit_pack_small',
  'cus_preview_auto_top_up', '2026-11-01T00:00:00.000Z');
