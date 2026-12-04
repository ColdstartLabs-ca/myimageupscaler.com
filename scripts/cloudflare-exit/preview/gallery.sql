INSERT INTO saved_images (
  id, user_id, storage_path, storage_backend, original_filename, file_size_bytes,
  width, height, model_used, processing_mode, created_at
) VALUES (
  'aaaabbbb-cccc-4ddd-8eee-ffffffffffff', '66666666-6666-4666-8666-666666666666',
  'preview/gallery.webp', 'r2', 'gallery.webp', 83214, 1200, 810, 'preview', 'upscale',
  '2026-12-04T04:00:00.000000Z'
), (
  'aaaabbbb-cccc-4ddd-8eee-eeeeeeeeeeee', '66666666-6666-4666-8666-666666666666',
  'preview/archived-only.webp', 'r2', 'archived-only.webp', 83214, 1200, 810, 'preview',
  'upscale', '2026-12-04T04:00:00.000001Z'
) ON CONFLICT(id) DO NOTHING;

INSERT INTO gallery_expiry_backups (
  image_id, user_id, storage_path, saved_row, sha256, size_bytes, source_etag, archive_key,
  archive_etag, backup_run_id, manifest_sha256, local_verified_at, remote_verified_at,
  registered_at, state
)
SELECT id, user_id, storage_path,
  json_object('id', id, 'user_id', user_id, 'storage_path', storage_path, 'storage_backend', storage_backend),
  '5247e7ed86428aa04336993c46fe0e6e01555e3e48052bc658f491e016a4053b', file_size_bytes,
  '"preview-source"', 'archive/gallery/' || id || '/5247e7ed86428aa04336993c46fe0e6e01555e3e48052bc658f491e016a4053b',
  '"preview-archive"', 'preview-gallery-archive',
  '5247e7ed86428aa04336993c46fe0e6e01555e3e48052bc658f491e016a4053b',
  '2026-12-04T04:00:00.000000Z', '2026-12-04T04:00:00.000000Z', '2026-12-04T04:00:00.000000Z',
  'deleting'
FROM saved_images WHERE id = 'aaaabbbb-cccc-4ddd-8eee-eeeeeeeeeeee'
ON CONFLICT(image_id) DO NOTHING;
