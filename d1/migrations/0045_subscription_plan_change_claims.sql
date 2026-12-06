CREATE TABLE subscription_plan_change_claims (
  subscription_id TEXT NOT NULL PRIMARY KEY REFERENCES subscriptions(id) ON DELETE CASCADE,
  claim_id TEXT NOT NULL,
  expires_at TEXT NOT NULL
) WITHOUT ROWID;
