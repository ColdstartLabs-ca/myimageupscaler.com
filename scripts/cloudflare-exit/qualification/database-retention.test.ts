import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { runD1DatabaseRetention } from '../../../server/services/databaseRetention.service';

test('D1 retention is bounded, preserves audit and attribution, and never deletes webhook dedupe rows', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const file of [
      '../../../d1/migrations/0001_webhook_events.sql',
      '../../../d1/migrations/0005_account_reads.sql',
      '../../../d1/migrations/0025_email_lifecycle.sql',
      '../../../d1/migrations/0036_database_retention.sql',
      '../preview/retention-fixture.sql',
    ]) {
      const sql = await readFile(new URL(file, import.meta.url), 'utf8');
      await db.batch(
        sql
          .split(';')
          .map(value => value.trim())
          .filter(Boolean)
          .map(value => db.prepare(value))
      );
    }
    const dry = await runD1DatabaseRetention(db, { dryRun: true, batchSize: 1 });
    assert.equal(dry.totalCandidates, 5);
    assert.equal(dry.totalDeleted, 0);
    assert.equal(await db.prepare('SELECT count(*) AS n FROM email_lifecycle_queue').first('n'), 6);

    const attempts = await Promise.all(
      Array.from({ length: 5 }, () => runD1DatabaseRetention(db, { batchSize: 1 }))
    );
    assert.deepEqual(attempts.map(result => result.totalDeleted).sort(), [0, 0, 0, 0, 5]);
    const repeat = await runD1DatabaseRetention(db, { dryRun: true });
    assert.equal(repeat.totalCandidates, 0);
    assert.deepEqual(
      (await db.prepare('SELECT id FROM email_lifecycle_queue ORDER BY id').all()).results.map(
        row => row.id
      ),
      [
        'retention-attribution',
        'retention-audit',
        'retention-holdout',
        'retention-pending',
        'retention-sent',
      ]
    );
    assert.equal(
      await db.prepare('SELECT count(*) AS n FROM email_queue_pruning_run_items').first('n'),
      1
    );
    assert.equal(
      await db
        .prepare('SELECT queue_id FROM email_lifecycle_events WHERE id=?')
        .bind('retention-click')
        .first('queue_id'),
      'retention-attribution'
    );
    assert.deepEqual(
      (await db.prepare('SELECT event_id,payload FROM webhook_events ORDER BY event_id').all())
        .results,
      [
        { event_id: 'evt_preview_retention_retry', payload: '{}' },
        { event_id: 'evt_preview_retention_terminal', payload: null },
      ]
    );
    assert.deepEqual(
      (await db.prepare('SELECT id FROM sync_runs ORDER BY id').all()).results.map(row => row.id),
      ['retention-sync-recent', 'retention-sync-running']
    );
  } finally {
    await runtime.dispose();
  }
});
