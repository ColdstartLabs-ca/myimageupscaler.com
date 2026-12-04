CREATE TABLE profiles (
  id TEXT PRIMARY KEY NOT NULL,
  stripe_customer_id TEXT UNIQUE,
  subscription_status TEXT CHECK (subscription_status IN ('active', 'trialing', 'past_due', 'canceled', 'unpaid')),
  subscription_tier TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  signup_country TEXT,
  region_tier TEXT CHECK (region_tier IN ('standard', 'restricted', 'paywalled')),
  is_flagged_freeloader INTEGER NOT NULL DEFAULT 0 CHECK (is_flagged_freeloader IN (0, 1)),
  engagement_discount_offered_at TEXT,
  engagement_discount_expires_at TEXT
) WITHOUT ROWID;

CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  price_id TEXT NOT NULL,
  current_period_start TEXT NOT NULL,
  current_period_end TEXT NOT NULL,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0, 1)),
  canceled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  trial_end TEXT,
  cancellation_reason TEXT,
  scheduled_price_id TEXT,
  scheduled_change_date TEXT,
  retention_claim_id TEXT,
  retention_claimed_at TEXT
) WITHOUT ROWID;

CREATE INDEX subscriptions_user_active_created
  ON subscriptions(user_id, created_at DESC) WHERE status IN ('active', 'trialing');
