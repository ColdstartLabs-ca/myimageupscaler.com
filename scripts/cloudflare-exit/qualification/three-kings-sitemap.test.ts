import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  readThreeKingsSitemap,
  publishThreeKingsSitemap,
} from '../../../server/cloudflare/three-kings-sitemap';
import { completeSyncRun, createSyncRun } from '../../../server/services/subscription-sync.service';

test('Three Kings D1 atomically publishes one ordered batch and keeps the sitemap on a failed write', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    for (const name of [
      '0001_webhook_events',
      '0005_account_reads',
      '0025_email_lifecycle',
      '0036_database_retention',
      '0037_three_kings_sitemap',
    ]) {
      const sql = await readFile(
        new URL(`../../../d1/migrations/${name}.sql`, import.meta.url),
        'utf8'
      );
      await db.batch(
        sql
          .split(';')
          .map(value => value.trim())
          .filter(Boolean)
          .map(value => db.prepare(value))
      );
    }
    assert.deepEqual(await readThreeKingsSitemap(db), []);
    const title = 'https://myimageupscaler.com/blog/synthetic-';
    const sourceProperty = 'sc-domain:example.test';
    const sourceRangeStart = '2026-10-01';
    const sourceRangeEnd = '2026-10-28';
    const row = (refresh: string, slug: string, score: number) => ({
      refresh_run_id: refresh,
      url: title + slug,
      slug,
      title: null,
      position: 7,
      impressions: 100,
      clicks: 5,
      ctr: 0.05,
      opportunity_score: score,
      position_score: 1,
      impression_score: 0.2,
      ctr_gap_score: 0.1,
      query_intent_score: 0.8,
      top_query: 'example query',
      source_property: sourceProperty,
      source_range_start: sourceRangeStart,
      source_range_end: sourceRangeEnd,
      source_lag_days: 3,
      last_refreshed_at: '2026-11-01T03:05:00.000Z',
    });
    const metadata = (refreshRunId: string, entryCount: number) => ({
      refreshRunId,
      entryCount,
      sourceProperty,
      sourceRangeStart,
      sourceRangeEnd,
    });
    const run = () => createSyncRun('three_kings_sitemap_refresh', db);
    const initial = await run();
    await publishThreeKingsSitemap(
      db,
      initial,
      [row('prior', 'prior', 0.8)],
      metadata('prior', 1),
      '2026-11-01T03:05:00.000Z'
    );
    const failure = await run();
    await assert.rejects(
      publishThreeKingsSitemap(
        db,
        failure,
        [row('bad', 'bad', Number.NaN)],
        metadata('bad', 1),
        '2026-11-01T03:06:00.000Z'
      ),
      /constraint/i
    );
    assert.deepEqual(
      (await readThreeKingsSitemap(db)).map(entry => entry.url),
      [title + 'prior']
    );
    await completeSyncRun(
      failure,
      { status: 'failed', errorMessage: 'Synthetic constraint failure' },
      db
    );
    const older = await run();
    const newer = await run();
    await Promise.all([
      publishThreeKingsSitemap(
        db,
        newer,
        [row('new', 'low', 0.1), row('new', 'high', 0.9)],
        metadata('new', 2),
        '2026-11-01T03:08:00.000Z'
      ),
      publishThreeKingsSitemap(
        db,
        older,
        [row('old', 'old', 0.5)],
        metadata('old', 1),
        '2026-11-01T03:07:00.000Z'
      ),
    ]);
    assert.deepEqual(
      (await readThreeKingsSitemap(db)).map(entry => entry.url),
      [title + 'high', title + 'low']
    );
    assert.deepEqual(
      (await db.prepare('SELECT DISTINCT refresh_run_id FROM three_kings_sitemap_entries').all())
        .results,
      [{ refresh_run_id: 'new' }]
    );
    assert.equal(
      await db
        .prepare('SELECT count(*) AS n FROM sync_runs WHERE status=?')
        .bind('failed')
        .first('n'),
      1
    );
  } finally {
    await runtime.dispose();
  }
});
