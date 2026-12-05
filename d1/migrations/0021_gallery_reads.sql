CREATE TABLE saved_images (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  storage_path TEXT NOT NULL,
  storage_backend TEXT NOT NULL CHECK (storage_backend IN ('supabase', 'r2')),
  original_filename TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0),
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  model_used TEXT NOT NULL,
  processing_mode TEXT NOT NULL CHECK (processing_mode IN ('upscale', 'enhance', 'both', 'custom')),
  created_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE INDEX saved_images_owner_created ON saved_images (user_id, created_at, id);

CREATE TABLE gallery_expiry_backups (
  image_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  storage_path TEXT NOT NULL CHECK (length(storage_path) > 0 AND substr(storage_path, 1, 1) <> '/' AND instr(storage_path, '..') = 0),
  saved_row TEXT NOT NULL CHECK (
    json_type(saved_row) = 'object'
    AND json_extract(saved_row, '$.id') IS image_id
    AND json_extract(saved_row, '$.user_id') IS user_id
    AND json_extract(saved_row, '$.storage_path') IS storage_path
    AND json_extract(saved_row, '$.storage_backend') IS 'r2'
  ),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  source_etag TEXT NOT NULL,
  archive_key TEXT NOT NULL CHECK (archive_key = 'archive/gallery/' || image_id || '/' || sha256),
  archive_etag TEXT NOT NULL,
  backup_run_id TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK (length(manifest_sha256) = 64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'),
  local_verified_at TEXT NOT NULL,
  remote_verified_at TEXT NOT NULL,
  registered_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready', 'deleting', 'completed')),
  attempt_id TEXT,
  started_at TEXT,
  completed_at TEXT
) WITHOUT ROWID;

CREATE INDEX gallery_expiry_backups_owner_state ON gallery_expiry_backups (user_id, state, image_id);
