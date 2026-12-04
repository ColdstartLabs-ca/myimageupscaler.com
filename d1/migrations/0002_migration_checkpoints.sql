CREATE TABLE migration_checkpoints (
  source TEXT PRIMARY KEY NOT NULL,
  position TEXT NOT NULL,
  batch_digest TEXT
) WITHOUT ROWID;

INSERT INTO migration_checkpoints (source, position) VALUES ('public.webhook_events', '0/0');
