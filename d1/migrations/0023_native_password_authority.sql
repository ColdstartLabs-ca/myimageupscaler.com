CREATE TABLE native_password_authority (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  switched_at TEXT NOT NULL
) WITHOUT ROWID;
