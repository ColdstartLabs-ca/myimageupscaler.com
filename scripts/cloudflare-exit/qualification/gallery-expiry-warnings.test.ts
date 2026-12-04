import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { queueD1GalleryExpiryWarnings } from '../../../server/cloudflare/gallery-expiry-warnings';
import {
  beginLifecycleDelivery,
  claimLifecycleDelivery,
} from '../../../server/cloudflare/email-lifecycle-delivery';

test('gallery scheduler warns only verified inactive free owners and blocks newly active recipients at dispatch', async () => {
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
    const now = new Date('2026-12-04T12:00:00.000Z');
    const activity = '2026-12-04T11:59:00.000Z';
    await db
      .prepare(
        `INSERT INTO email_lifecycle_campaigns
      (id,key,name,category,template_name,email_type,priority,created_at,updated_at)
      VALUES ('gallery','gallery_expiry_warning','Warning','gallery','gallery-expiry-warning','transactional','transactional',?,?)`
      )
      .bind(old, old)
      .run();
    for (const user of ['inactive', 'paid', 'recent', 'missing']) {
      await db.batch([
        db
          .prepare('INSERT INTO profiles(id,created_at,updated_at) VALUES (?,?,?)')
          .bind(user, old, old),
        db
          .prepare(
            'INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)'
          )
          .bind(user, user, user + '@example.test', old, old),
        db
          .prepare(
            `INSERT INTO saved_images(id,user_id,storage_path,storage_backend,original_filename,file_size_bytes,width,height,model_used,processing_mode,created_at)
          VALUES (?,?,?,'r2','img.png',100,10,10,'test','upscale',?)`
          )
          .bind(user, user, 'gallery/' + user, old),
        db
          .prepare(
            'INSERT INTO credit_balance_projection(user_id,seq,subscription,purchased) VALUES (?,0,0,?)'
          )
          .bind(user, user === 'paid' ? 1 : 0),
      ]);
      if (user !== 'missing')
        await db
          .prepare('INSERT INTO gallery_auth_activity(user_id,observed_at) VALUES (?,?)')
          .bind(user, user === 'recent' ? activity.replace('Z', '000Z') : old)
          .run();
    }
    const [first, second] = await Promise.all([
      queueD1GalleryExpiryWarnings(db, 50, now),
      queueD1GalleryExpiryWarnings(db, 50, now),
    ]);
    assert.equal(first.warned + second.warned, 1);
    const row = await db
      .prepare('SELECT id,user_id FROM email_lifecycle_queue')
      .first<{ id: string; user_id: string }>();
    assert.equal(row?.user_id, 'inactive');
    const claim = await claimLifecycleDelivery(db, row!.id, now);
    assert.equal(claim.status, 'claimed');
    if (claim.status !== 'claimed') throw new Error('Expected gallery claim');
    await db
      .prepare("UPDATE gallery_auth_activity SET observed_at=? WHERE user_id='inactive'")
      .bind(activity.replace('Z', '000Z'))
      .run();
    assert.equal(await beginLifecycleDelivery(db, row!.id, claim.claimId, now, true), false);
    assert.equal((await queueD1GalleryExpiryWarnings(db, 50, now)).warned, 0);
    assert.deepEqual(
      await db
        .prepare('SELECT status,reason,delivery_started_at FROM email_lifecycle_queue')
        .first(),
      { status: 'cancelled', reason: 'gallery_expiry_anchor_changed', delivery_started_at: null }
    );
  } finally {
    await runtime.dispose();
  }
});
