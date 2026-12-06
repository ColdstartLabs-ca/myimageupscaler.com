import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { releaseD1LifecycleHoldout } from '../../../server/cloudflare/lifecycle-holdout';

test('holdout release matches the source SHA-256 ranking and settles one UTC cohort', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const database = await runtime.getD1Database('APP_DB');
    for (const file of ['0005_account_reads', '0025_email_lifecycle', '0029_lifecycle_holdout']) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${file}.sql`, import.meta.url),
        'utf8'
      );
      await database.batch(
        sql
          .split(';')
          .map(statement => statement.trim())
          .filter(Boolean)
          .map(statement => database.prepare(statement))
      );
    }
    const now = new Date('2026-12-04T09:00:00Z');
    const timestamp = now.toISOString();
    const ids = Array.from(
      { length: 89 },
      (_, index) => 'holdout-' + String(index).padStart(3, '0')
    );
    const rows = ids.map((id, i) => ({ id, country: i < 80 ? 'CA' : 'US' }));
    await database.batch([
      database
        .prepare(
          `INSERT INTO email_lifecycle_campaigns (id,key,name,category,template_name,email_type,created_at,updated_at)
        VALUES ('preview-hold','preview-hold','Fixture','fixture','welcome','marketing',?,?)`
        )
        .bind(timestamp, timestamp),
      database
        .prepare(
          `INSERT INTO profiles (id,signup_country,created_at,updated_at)
        SELECT json_extract(value,'$.id'), json_extract(value,'$.country'), ?1, ?1 FROM json_each(?2)`
        )
        .bind(timestamp, JSON.stringify(rows)),
      database
        .prepare(
          `INSERT INTO email_lifecycle_queue
        (id,user_id,campaign_key,recipient_email,scheduled_for,created_at,updated_at,recipient_value_decision,recipient_value_policy_version)
        SELECT id,id,'preview-hold','synthetic@example.test',?1,?1,?1,'hold_experiment','v1' FROM profiles`
        )
        .bind(timestamp),
    ]);
    assert.equal(await releaseD1LifecycleHoldout(database, now, 2), 0);
    const released = await Promise.all(
      Array.from({ length: 8 }, () => releaseD1LifecycleHoldout(database, now, 2))
    );
    assert.equal(
      released.reduce((total, count) => total + count, 0),
      2
    );
    assert.equal(await releaseD1LifecycleHoldout(database, now, 100), 0);
    const expected = rows
      .filter(row => row.country === 'CA')
      .map(({ id }) => ({
        id,
        hash: createHash('sha256')
          .update('v1|2026-12-04|' + id + '|CA|preview-hold')
          .digest('hex'),
      }))
      .sort((a, b) => a.hash.localeCompare(b.hash))
      .slice(0, 2)
      .map(({ id }) => ({ id, recipient_value_holdout_released_at: '2026-12-04T00:00:00.000Z' }))
      .sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(
      (
        await database
          .prepare(
            `SELECT id, recipient_value_holdout_released_at FROM email_lifecycle_queue
      WHERE recipient_value_holdout_released_at IS NOT NULL ORDER BY id`
          )
          .all()
      ).results,
      expected
    );
  } finally {
    await runtime.dispose();
  }
});
