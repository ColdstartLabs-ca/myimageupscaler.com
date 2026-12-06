CREATE TABLE billing_payment_failures (
  failure_object_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  purchase_type TEXT NOT NULL CHECK (purchase_type IN ('subscription', 'credit_pack', 'unknown')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL,
  failure_type TEXT NOT NULL,
  recovery_channel TEXT NOT NULL,
  failed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'),
  recovered_at TEXT,
  recovery_source_object_id TEXT
) WITHOUT ROWID;

CREATE INDEX billing_payment_failures_user_open
  ON billing_payment_failures(user_id, failed_at DESC)
  WHERE recovered_at IS NULL;
