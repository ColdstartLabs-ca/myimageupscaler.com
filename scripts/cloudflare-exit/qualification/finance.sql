CREATE TABLE IF NOT EXISTS finance_events (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS finance_profiles (
  run_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  subscription INTEGER NOT NULL CHECK (subscription >= 0),
  purchased INTEGER NOT NULL CHECK (purchased >= 0),
  PRIMARY KEY (run_id, user_id)
) WITHOUT ROWID;
