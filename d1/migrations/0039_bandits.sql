CREATE TABLE experiment_arms (
  id INTEGER PRIMARY KEY,
  experiment_key TEXT NOT NULL,
  context_key TEXT NOT NULL DEFAULT 'global',
  arm_key TEXT NOT NULL,
  arm_config TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(arm_config)),
  impressions INTEGER NOT NULL DEFAULT 0,
  rewards INTEGER NOT NULL DEFAULT 0,
  revenue_cents INTEGER NOT NULL DEFAULT 0,
  guardrail_failures INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (experiment_key, context_key, arm_key)
);

CREATE TABLE experiment_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_key TEXT NOT NULL,
  context_key TEXT NOT NULL,
  arm_id INTEGER NOT NULL REFERENCES experiment_arms(id),
  assignment_key TEXT NOT NULL,
  surface TEXT NOT NULL,
  metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata)),
  assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (experiment_key, context_key, assignment_key)
);

CREATE TABLE experiment_rewards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_key TEXT NOT NULL,
  context_key TEXT NOT NULL,
  arm_id INTEGER NOT NULL REFERENCES experiment_arms(id),
  assignment_key TEXT,
  reward_type TEXT NOT NULL,
  reward_value INTEGER NOT NULL DEFAULT 1,
  revenue_cents INTEGER NOT NULL DEFAULT 0,
  source_event TEXT,
  purchase_id TEXT,
  metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata)),
  rewarded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX experiment_rewards_arm ON experiment_rewards(arm_id, rewarded_at);
CREATE UNIQUE INDEX experiment_rewards_purchase ON experiment_rewards(purchase_id, experiment_key)
  WHERE purchase_id IS NOT NULL;

CREATE TABLE pricing_bandit_arms (
  id INTEGER PRIMARY KEY,
  region TEXT NOT NULL,
  discount_percent INTEGER NOT NULL,
  impressions INTEGER NOT NULL DEFAULT 0,
  conversions INTEGER NOT NULL DEFAULT 0,
  revenue_cents INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (region, discount_percent)
);

CREATE TABLE pricing_bandit_conversions (
  purchase_id TEXT PRIMARY KEY NOT NULL,
  arm_id INTEGER NOT NULL REFERENCES pricing_bandit_arms(id),
  revenue_cents INTEGER NOT NULL CHECK (revenue_cents >= 0)
) WITHOUT ROWID;
