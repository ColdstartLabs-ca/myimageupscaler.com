CREATE TABLE repeat_purchase_rollout (
  id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  auto_top_up_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_top_up_enabled IN (0, 1)),
  auto_top_up_percent INTEGER NOT NULL DEFAULT 0 CHECK (auto_top_up_percent BETWEEN 0 AND 100),
  repeat_purchase_enabled INTEGER NOT NULL DEFAULT 1 CHECK (repeat_purchase_enabled IN (0, 1)),
  repeat_purchase_percent INTEGER NOT NULL DEFAULT 0 CHECK (repeat_purchase_percent BETWEEN 0 AND 100),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) WITHOUT ROWID;

CREATE TABLE auto_top_up_checkout_consents (
  consent_version TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  checkout_session_id TEXT UNIQUE,
  threshold_credits INTEGER NOT NULL CHECK (threshold_credits BETWEEN 1 AND 50),
  pack_key TEXT NOT NULL CHECK (pack_key IN ('small', 'medium')),
  stripe_price_id TEXT NOT NULL,
  stripe_customer_id TEXT NOT NULL,
  consented_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) WITHOUT ROWID;

CREATE INDEX auto_top_up_checkout_consents_user
  ON auto_top_up_checkout_consents(user_id, created_at DESC);

CREATE TABLE auto_top_up_settings (
  user_id TEXT NOT NULL PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  pending_enabled INTEGER NOT NULL DEFAULT 0 CHECK (pending_enabled IN (0, 1)),
  threshold_credits INTEGER NOT NULL CHECK (threshold_credits BETWEEN 1 AND 50),
  pack_key TEXT NOT NULL CHECK (pack_key IN ('small', 'medium')),
  stripe_price_id TEXT NOT NULL,
  stripe_customer_id TEXT NOT NULL,
  stripe_payment_method_id TEXT,
  consent_version TEXT NOT NULL,
  checkout_session_id TEXT UNIQUE,
  consented_at TEXT NOT NULL,
  last_refill_at TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  failure_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  charge_claim_id TEXT,
  charge_claimed_at TEXT
) WITHOUT ROWID;
