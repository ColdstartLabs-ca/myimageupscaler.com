CREATE TABLE blog_images (
  id TEXT PRIMARY KEY NOT NULL,
  url TEXT UNIQUE NOT NULL,
  storage_path TEXT NOT NULL,
  alt_text TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags) AND json_type(tags) = 'array'),
  description TEXT NOT NULL,
  image_type TEXT NOT NULL CHECK (image_type IN ('featured', 'inline')),
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  prompt TEXT,
  used_in_posts TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(used_in_posts) AND json_type(used_in_posts) = 'array'),
  created_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE INDEX blog_images_by_created ON blog_images(created_at DESC, id);
CREATE INDEX blog_images_by_type ON blog_images(image_type, created_at DESC, id);
