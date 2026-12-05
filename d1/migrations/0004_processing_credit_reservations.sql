CREATE TABLE processing_credit_reservations (
  job_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  usage_transaction_id TEXT NOT NULL UNIQUE REFERENCES credit_transactions(id),
  refund_transaction_id TEXT UNIQUE REFERENCES credit_transactions(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  consumed_subscription INTEGER NOT NULL CHECK (consumed_subscription >= 0),
  consumed_purchased INTEGER NOT NULL CHECK (consumed_purchased >= 0),
  status TEXT NOT NULL CHECK (status IN ('processing', 'completed', 'refunded', 'quarantined')),
  output_url TEXT,
  output_mime_type TEXT,
  output_expires_at TEXT,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  refunded_at TEXT,
  updated_at TEXT NOT NULL,
  CHECK (consumed_subscription + consumed_purchased = amount)
) WITHOUT ROWID;

CREATE INDEX processing_credit_reservations_stale_idx
  ON processing_credit_reservations(created_at) WHERE status = 'processing';
