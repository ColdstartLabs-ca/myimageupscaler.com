import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { finishLifecycleDelivery } from '../../../server/cloudflare/email-lifecycle-delivery';

test('gallery warning delivery preserves exact owner, activity anchor and proof after queue pruning', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const file of [
      '0005_account_reads',
      '0025_email_lifecycle',
      '0026_email_delivery_attempt',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        sql
          .split(';')
          .map(statement => statement.trim())
          .filter(Boolean)
          .map(statement => db.prepare(statement))
      );
    }
    const noticeMigration = await readFile(
      new URL('../../../d1/migrations/0031_gallery_expiry_notices.sql', import.meta.url),
      'utf8'
    );
    await db.batch(
      noticeMigration
        .trim()
        .split(/;\n\n/)
        .map(statement => db.prepare(statement))
    );
    const anchor = '2026-11-04T10:00:00.123456Z';
    const delivery = new Date('2026-12-04T12:00:00.000Z');
    await db.batch([
      db
        .prepare(
          "INSERT INTO profiles (id, created_at, updated_at) VALUES ('owner',?,?),('other',?,?)"
        )
        .bind(anchor, anchor, anchor, anchor),
      db
        .prepare(
          "INSERT INTO email_lifecycle_campaigns (id,key,name,category,template_name,email_type,created_at,updated_at) VALUES ('campaign','gallery_expiry_warning','Warning','gallery','gallery-expiry-warning','transactional',?,?)"
        )
        .bind(anchor, anchor),
      db
        .prepare(
          "INSERT INTO gallery_expiry_notices (id,user_id,activity_anchor,created_at,updated_at) VALUES ('notice','owner',?,?,?)"
        )
        .bind(anchor, anchor, anchor),
    ]);
    async function send(queueId: string, owner: string, activity: string): Promise<void> {
      await db
        .prepare(
          `INSERT INTO email_lifecycle_queue
        (id,campaign_key,user_id,recipient_email,scheduled_for,created_at,updated_at,processing_claim_id,delivery_started_at,metadata)
        VALUES (?,'gallery_expiry_warning',?,'gallery@example.test',?,?,?,?,?,?)`
        )
        .bind(
          queueId,
          owner,
          anchor,
          anchor,
          anchor,
          queueId,
          anchor,
          JSON.stringify({ notice_id: 'notice', activity_anchor: activity })
        )
        .run();
      assert.equal(
        await finishLifecycleDelivery(db, queueId, queueId, 'sent', delivery, undefined, {
          provider: 'fixture',
        }),
        true
      );
      await db.prepare('DELETE FROM email_lifecycle_queue WHERE id = ?').bind(queueId).run();
    }
    await send('wrong-owner', 'other', '2026-11-04T11:00:00.123456+01:00');
    await send('wrong-microsecond', 'owner', '2026-11-04T11:00:00.123457+01:00');
    assert.equal(
      (await db.prepare('SELECT warning_sent_at FROM gallery_expiry_notices').first())
        ?.warning_sent_at,
      null
    );
    await send('exact-owner', 'owner', '2026-11-04T11:00:00.123456+01:00');
    assert.deepEqual(
      await db.prepare('SELECT warning_sent_at,queue_id FROM gallery_expiry_notices').first(),
      { warning_sent_at: delivery.toISOString(), queue_id: null }
    );
    assert.equal(
      (
        await db
          .prepare("SELECT count(*) AS n FROM email_lifecycle_events WHERE event_type='sent'")
          .first()
      )?.n,
      3
    );
  } finally {
    await runtime.dispose();
  }
});
