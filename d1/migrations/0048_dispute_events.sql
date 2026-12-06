ALTER TABLE profiles ADD COLUMN dispute_status TEXT DEFAULT 'none'
  CHECK (dispute_status IN ('none', 'pending', 'resolved', 'lost'));

CREATE TABLE dispute_events (
  id TEXT NOT NULL PRIMARY KEY,
  dispute_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  charge_id TEXT,
  invoice_id TEXT,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  credits_held INTEGER NOT NULL CHECK (credits_held >= 0),
  status TEXT NOT NULL CHECK (status IN ('created', 'updated', 'closed', 'won')),
  reason TEXT,
  evidence_due_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) WITHOUT ROWID;

CREATE INDEX dispute_events_dispute_id ON dispute_events(dispute_id);
CREATE INDEX dispute_events_owner_status ON dispute_events(user_id,status);
