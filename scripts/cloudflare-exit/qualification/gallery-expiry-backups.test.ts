import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  finishD1GalleryExpiry,
  leaseD1GalleryExpiry,
  releaseD1GalleryExpiry,
} from '../../../server/cloudflare/gallery-expiry-backups';

test('verified gallery delete is leased once and rechecks activity, proof and exact image identity before finalizing', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const file of [
      '0003_credit_projection',
      '0004_processing_credit_reservations',
      '0005_account_reads',
      '0012_native_auth',
      '0021_gallery_reads',
      '0025_email_lifecycle',
      '0026_email_delivery_attempt',
      '0031_gallery_expiry_notices',
      '0032_gallery_auth_activity',
      '0033_gallery_expiry_eligibility',
      '0034_gallery_expiry_claims',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        (file >= '0031' ? sql.trim().split(/;\n\n/) : sql.split(';'))
          .map(statement => statement.trim())
          .filter(Boolean)
          .map(statement => db.prepare(statement))
      );
    }
    const old = '2026-11-01T10:00:00.123456Z';
    const warning = '2026-11-24T11:00:00.000Z';
    const now = new Date('2026-12-04T12:00:00.000Z');
    const hash = 'a'.repeat(64);
    const saved = {
      id: 'image',
      user_id: 'owner',
      storage_path: 'owner/photo.png',
      storage_backend: 'r2',
      original_filename: 'photo.png',
      file_size_bytes: 10,
      width: 1,
      height: 2,
      model_used: 'fixture',
      processing_mode: 'upscale',
      created_at: '2026-11-01T11:00:00.123456+01:00',
    };
    await db.batch([
      db
        .prepare("INSERT INTO profiles(id,created_at,updated_at) VALUES ('owner',?,?)")
        .bind(old, old),
      db
        .prepare(
          `INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('owner','Owner','o@example.test',1,?,?)`
        )
        .bind(old, old),
      db.prepare("INSERT INTO credit_balance_projection VALUES ('owner',0,0,0)"),
      db.prepare("INSERT INTO gallery_auth_activity VALUES ('owner',?)").bind(old),
      db
        .prepare(
          `INSERT INTO saved_images
        (id,user_id,storage_path,storage_backend,original_filename,file_size_bytes,width,height,model_used,processing_mode,created_at)
        VALUES ('image','owner','owner/photo.png','r2','photo.png',10,1,2,'fixture','upscale',?)`
        )
        .bind(old),
      db
        .prepare(
          "INSERT INTO gallery_expiry_notices(id,user_id,activity_anchor,warning_sent_at,created_at,updated_at) VALUES ('notice','owner',?,?,?,?)"
        )
        .bind(old, warning, warning, warning),
      db
        .prepare(
          `INSERT INTO gallery_expiry_backups (image_id,user_id,storage_path,saved_row,sha256,size_bytes,source_etag,archive_key,archive_etag,
        backup_run_id,manifest_sha256,local_verified_at,remote_verified_at,registered_at)
        VALUES ('image','owner','owner/photo.png',?,?,10,'"source"',?,'"archive"','fixture',?,?,?,?)`
        )
        .bind(
          JSON.stringify(saved),
          hash,
          'archive/gallery/image/' + hash,
          hash,
          now.toISOString(),
          now.toISOString(),
          now.toISOString()
        ),
    ]);
    const claims = await Promise.all(
      Array.from({ length: 5 }, () => leaseD1GalleryExpiry(db, now, 'ready'))
    );
    const [row] = claims.flat();
    assert.equal(claims.flat().length, 1);
    assert.ok(row.attempt_id);
    await db
      .prepare("UPDATE gallery_auth_activity SET observed_at=? WHERE user_id='owner'")
      .bind(now.toISOString())
      .run();
    assert.equal(await finishD1GalleryExpiry(db, 'image', row.attempt_id, now), 'restore_required');
    const [recovery] = await leaseD1GalleryExpiry(
      db,
      new Date(now.getTime() + 5 * 60_000),
      'deleting'
    );
    assert.notEqual(recovery.attempt_id, row.attempt_id);
    assert.equal(await releaseD1GalleryExpiry(db, 'image', row.attempt_id, '"changed"'), false);
    assert.equal(
      await releaseD1GalleryExpiry(db, 'image', recovery.attempt_id, '"restored"'),
      true
    );
    assert.equal((await leaseD1GalleryExpiry(db, now, 'ready')).length, 0);
    await db
      .prepare("UPDATE gallery_auth_activity SET observed_at=? WHERE user_id='owner'")
      .bind(old)
      .run();
    const [retry] = await leaseD1GalleryExpiry(db, now, 'ready');
    await db.prepare("UPDATE saved_images SET width=2 WHERE id='image'").run();
    assert.equal(
      await finishD1GalleryExpiry(db, 'image', retry.attempt_id, now),
      'restore_required'
    );
    await db.prepare("UPDATE saved_images SET width=1 WHERE id='image'").run();
    assert.equal(await finishD1GalleryExpiry(db, 'image', retry.attempt_id, now), 'completed');
    assert.equal(await finishD1GalleryExpiry(db, 'image', retry.attempt_id, now), 'completed');
    assert.equal(await db.prepare("SELECT id FROM saved_images WHERE id='image'").first(), null);
    assert.equal(
      (await db.prepare("SELECT state FROM gallery_expiry_backups WHERE image_id='image'").first())
        ?.state,
      'completed'
    );
  } finally {
    await runtime.dispose();
  }
});
