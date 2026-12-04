CREATE TABLE revenue_recovery_intents (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  audience_key TEXT NOT NULL,
  source TEXT NOT NULL,
  source_id TEXT,
  price_id TEXT,
  purchase_type TEXT CHECK (purchase_type IN ('subscription', 'credit_pack')),
  selected_key TEXT,
  trigger TEXT,
  pricing_region TEXT,
  credits_remaining INTEGER,
  free_usage_count INTEGER,
  context TEXT NOT NULL DEFAULT '{}' CHECK (json_type(context) = 'object'),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'queued', 'converted', 'suppressed', 'expired')),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  queued_at TEXT,
  converted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  identity_verified_at TEXT,
  consent_basis TEXT CHECK (consent_basis = 'email_preferences.marketing_emails'),
  source_surface TEXT,
  expires_at TEXT,
  UNIQUE (user_id, audience_key)
) WITHOUT ROWID;

CREATE INDEX revenue_recovery_intents_status_seen ON revenue_recovery_intents(status, last_seen_at DESC);
CREATE INDEX revenue_recovery_intents_audience_status ON revenue_recovery_intents(audience_key, status);
CREATE INDEX revenue_recovery_intents_active_expiry ON revenue_recovery_intents(expires_at)
  WHERE status = 'active';
