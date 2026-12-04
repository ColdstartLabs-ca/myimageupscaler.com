CREATE TABLE auto_top_up_attempts (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL UNIQUE,
  starting_balance INTEGER NOT NULL CHECK (starting_balance >= 0),
  status TEXT NOT NULL CHECK (status IN ('claimed', 'payment_pending', 'succeeded', 'failed', 'cancelled')),
  stripe_payment_intent_id TEXT UNIQUE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL,
  credited_transaction_id TEXT REFERENCES credit_transactions(id),
  error_class TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  failure_notification_pending INTEGER NOT NULL DEFAULT 0 CHECK (failure_notification_pending IN (0, 1)),
  failure_notified_at TEXT,
  failure_notification_claim_id TEXT,
  failure_notification_claimed_at TEXT,
  pack_key TEXT CHECK (pack_key IN ('small', 'medium')),
  credits INTEGER CHECK (credits > 0),
  CHECK (status IN ('failed', 'cancelled', 'succeeded') OR (pack_key IS NOT NULL AND credits IS NOT NULL))
) WITHOUT ROWID;

CREATE INDEX auto_top_up_attempts_user_created ON auto_top_up_attempts(user_id, created_at DESC);
CREATE INDEX auto_top_up_settings_charge_claim ON auto_top_up_settings(charge_claim_id)
  WHERE charge_claim_id IS NOT NULL;
