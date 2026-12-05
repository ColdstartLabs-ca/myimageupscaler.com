import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  patchEmailPreferences,
  readEmailPreferences,
} from '../../../server/cloudflare/email-preferences';

test('email opt-out preserves neighboring switches and cancels the exact owner queue in D1', async () => {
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
          .map(part => part.trim())
          .filter(Boolean)
          .map(part => db.prepare(part))
      );
    }
    const [owner, neighbor] = [crypto.randomUUID(), crypto.randomUUID()];
    const now = new Date().toISOString();
    for (const userId of [owner, neighbor]) {
      await db
        .prepare('INSERT INTO profiles (id, created_at, updated_at) VALUES (?, ?, ?)')
        .bind(userId, now, now)
        .run();
    }
    await db
      .prepare(
        `INSERT INTO email_lifecycle_campaigns (id, key, name, category, template_name, email_type, created_at, updated_at)
       VALUES ('campaign-id', 'campaign', 'Campaign', 'marketing', 'test-template', 'marketing', ?, ?)`
      )
      .bind(now, now)
      .run();
    for (const [id, userId, status] of [
      ['owner', owner, 'pending'],
      ['neighbor', neighbor, 'pending'],
      ['sent', owner, 'sent'],
    ]) {
      await db
        .prepare(
          `INSERT INTO email_lifecycle_queue (id, campaign_key, user_id, recipient_email, scheduled_for, status, created_at, updated_at)
         VALUES (?, 'campaign', ?, 'synthetic@example.test', ?, ?, ?, ?)`
        )
        .bind(id, userId, now, status, now, now)
        .run();
    }

    assert.equal(await readEmailPreferences(db, owner), null);
    await db
      .prepare(
        `CREATE TRIGGER fixture_fail_unsubscribe BEFORE INSERT ON email_lifecycle_events
       BEGIN SELECT RAISE(ABORT, 'Fixture event failure'); END`
      )
      .run();
    await assert.rejects(
      patchEmailPreferences(db, owner, { marketing_emails: false }),
      /Fixture event failure/
    );
    assert.equal(await readEmailPreferences(db, owner), null);
    assert.equal(
      await db
        .prepare("SELECT status FROM email_lifecycle_queue WHERE id = 'owner'")
        .first('status'),
      'pending'
    );
    await db.prepare('DROP TRIGGER fixture_fail_unsubscribe').run();

    await Promise.all([
      patchEmailPreferences(db, owner, { marketing_emails: false }),
      patchEmailPreferences(db, owner, { low_credit_alerts: false }),
    ]);
    const preferences = await readEmailPreferences(db, owner);
    assert.equal(preferences?.marketing_emails, false);
    assert.equal(preferences?.product_updates, true);
    assert.equal(preferences?.low_credit_alerts, false);
    assert.equal(await readEmailPreferences(db, neighbor), null);
    const { results } = await db
      .prepare('SELECT id, status FROM email_lifecycle_queue ORDER BY id')
      .all();
    assert.deepEqual(results, [
      { id: 'neighbor', status: 'pending' },
      { id: 'owner', status: 'cancelled' },
      { id: 'sent', status: 'sent' },
    ]);
    assert.equal(
      await db
        .prepare('SELECT count(*) AS n FROM email_lifecycle_events WHERE user_id = ?')
        .bind(owner)
        .first('n'),
      2
    );
  } finally {
    await runtime.dispose();
  }
});
