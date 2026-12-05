CREATE TABLE credit_transactions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('purchase', 'subscription', 'usage', 'refund', 'bonus', 'plan_upgrade', 'plan_downgrade', 'trial', 'expiration', 'clawback')),
  reference_id TEXT,
  description TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_credit_transactions_user_created
  ON credit_transactions(user_id, created_at DESC, id);
CREATE INDEX idx_credit_transactions_reference ON credit_transactions(reference_id);

CREATE TABLE credit_balance_projection (
  user_id TEXT PRIMARY KEY NOT NULL,
  seq INTEGER NOT NULL,
  subscription INTEGER NOT NULL CHECK (subscription BETWEEN 0 AND 2147483647),
  purchased INTEGER NOT NULL CHECK (purchased BETWEEN 0 AND 2147483647)
) WITHOUT ROWID;
