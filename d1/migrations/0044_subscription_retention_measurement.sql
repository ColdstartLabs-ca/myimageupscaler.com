CREATE TABLE subscription_retention_events (
  id TEXT NOT NULL PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'holdout_assigned', 'offer_shown', 'offer_accepted', 'cancellation_scheduled',
    'cancellation_completed', 'later_cancellation', 'invoice_paid', 'billing_error', 'refund', 'chargeback'
  )),
  variant TEXT NOT NULL CHECK (variant IN ('treatment', 'holdout')),
  reason TEXT,
  current_price_id TEXT,
  target_price_id TEXT,
  current_monthly_cents INTEGER CHECK (current_monthly_cents >= 0),
  target_monthly_cents INTEGER CHECK (target_monthly_cents >= 0),
  amount_cents INTEGER CHECK (amount_cents >= 0),
  metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata)),
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) WITHOUT ROWID;

CREATE INDEX subscription_retention_events_subscription_time
  ON subscription_retention_events(subscription_id, occurred_at);
CREATE INDEX subscription_retention_events_type_time
  ON subscription_retention_events(event_type, occurred_at);
