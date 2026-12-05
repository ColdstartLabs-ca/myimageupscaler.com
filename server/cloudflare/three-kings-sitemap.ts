import type { IAccountDatabase } from './account-database';

const latestRun = `SELECT json_extract(metadata, '$.refreshRunId')
  FROM sync_runs WHERE job_type = 'three_kings_sitemap_refresh' AND status = 'completed'
  ORDER BY completed_at DESC, id DESC LIMIT 1`;

interface IThreeKingsSitemapEntry {
  url: string;
  opportunity_score: number;
  last_refreshed_at: string;
}

interface IThreeKingsEntry extends IThreeKingsSitemapEntry {
  refresh_run_id: string;
  slug: string;
  title: string | null;
  position: number;
  impressions: number;
  clicks: number;
  ctr: number;
  position_score: number;
  impression_score: number;
  ctr_gap_score: number;
  query_intent_score: number;
  top_query: string | null;
  source_property: string;
  source_range_start: string;
  source_range_end: string;
  source_lag_days: number;
}

export async function readThreeKingsSitemap(
  db: IAccountDatabase
): Promise<IThreeKingsSitemapEntry[]> {
  const [rows] = await db.batch([
    db.prepare(`SELECT url, opportunity_score, last_refreshed_at
      FROM three_kings_sitemap_entries WHERE refresh_run_id = (${latestRun})
      ORDER BY opportunity_score DESC, url`),
  ]);
  return rows.results as IThreeKingsSitemapEntry[];
}

export async function publishThreeKingsSitemap(
  db: IAccountDatabase,
  syncRunId: string,
  rows: IThreeKingsEntry[],
  metadata: {
    refreshRunId: string;
    entryCount: number;
    sourceProperty: string;
    sourceRangeStart: string;
    sourceRangeEnd: string;
  },
  completedAt: string
): Promise<void> {
  const fields = [
    'id',
    'refresh_run_id',
    'url',
    'slug',
    'title',
    'position',
    'impressions',
    'clicks',
    'ctr',
    'opportunity_score',
    'position_score',
    'impression_score',
    'ctr_gap_score',
    'query_intent_score',
    'top_query',
    'source_property',
    'source_range_start',
    'source_range_end',
    'source_lag_days',
    'last_refreshed_at',
  ];
  const [_, publication] = await db.batch([
    db
      .prepare(
        `INSERT INTO three_kings_sitemap_entries (${fields.join(', ')})
      SELECT ${fields.map(field => "json_extract(value, '$." + field + "')").join(', ')}
      FROM json_each(?) WHERE EXISTS (
        SELECT 1 FROM sync_runs WHERE id = ? AND job_type = 'three_kings_sitemap_refresh' AND status = 'running'
      )`
      )
      .bind(JSON.stringify(rows.map(row => ({ ...row, id: crypto.randomUUID() }))), syncRunId),
    db
      .prepare(
        `UPDATE sync_runs SET status = 'completed', completed_at = ?, records_processed = ?, metadata = ?
        WHERE id = ? AND job_type = 'three_kings_sitemap_refresh' AND status = 'running' RETURNING id`
      )
      .bind(completedAt, rows.length, JSON.stringify(metadata), syncRunId),
    db
      .prepare(
        `DELETE FROM three_kings_sitemap_entries WHERE refresh_run_id <> (${latestRun})
      AND EXISTS (SELECT 1 FROM sync_runs WHERE id = ? AND status = 'completed'
       AND json_extract(metadata, '$.refreshRunId') = ?)`
      )
      .bind(syncRunId, metadata.refreshRunId),
  ]);
  if (!publication.results.length) throw new Error('Three Kings refresh run is unavailable');
}
