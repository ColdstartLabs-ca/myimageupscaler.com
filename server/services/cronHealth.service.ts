import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { supabaseAdmin } from '@server/supabase/supabaseAdmin';

// Jobs whose freshness the health path checks. The key is the durable
// cron_job_health.job_key value (PRD-SQR-03 AC-1). The obsolete upscale input
// cleanup route is gone in this lane, so it is not an expected job.
export const CRON_JOB_KEYS = {
  databaseRetention: 'database-retention',
  galleryCleanup: 'gallery-cleanup',
} as const;

export type CronJobKey = (typeof CRON_JOB_KEYS)[keyof typeof CRON_JOB_KEYS];

// Jobs the cron worker deliberately skips (PAUSED_CLEANUP_ENDPOINTS in
// workers/cron/index.ts) until the verified-backup retention rollout. A paused
// job never records success, so expecting it would keep health degraded and
// fire a daily quota alert. A unit test keeps this list equal to the worker's.
export const PAUSED_CRON_JOB_KEYS: readonly CronJobKey[] = [CRON_JOB_KEYS.galleryCleanup];

const EXPECTED_CRON_JOB_KEYS: readonly CronJobKey[] = Object.values(CRON_JOB_KEYS).filter(
  key => !PAUSED_CRON_JOB_KEYS.includes(key)
);

// Freshness budget per job, in minutes, matched to the cron schedule. Hourly
// jobs go stale after two hours; the daily gallery cleanup gets 26 hours
// (24 hours plus a two-hour slack window).
export const CRON_JOB_STALENESS_MINUTES: Record<CronJobKey, number> = {
  'database-retention': 120,
  'gallery-cleanup': 26 * 60,
};

export interface ICronJobHealth {
  jobKey: string;
  lastSuccessAt: string | null;
  counts: Record<string, unknown>;
  stale: boolean;
}

/**
 * Record a durable measured-success marker for a scheduled job. Throws on any
 * write failure so a missing or broken record is visible instead of silent.
 */
export async function recordCronJobSuccess(
  jobKey: CronJobKey,
  counts: Record<string, number>
): Promise<string> {
  const db = configuredApplicationDatabase('APP_HEALTH_ON_D1');
  if (db) {
    const [write] = await db.batch([
      db
        .prepare(
          `INSERT INTO cron_job_health (job_key, last_success_at, counts, updated_at)
           VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
           ON CONFLICT(job_key) DO UPDATE SET last_success_at = excluded.last_success_at,
             counts = excluded.counts, updated_at = excluded.updated_at
           RETURNING last_success_at`
        )
        .bind(jobKey, JSON.stringify(counts)),
    ]);
    return (write.results[0] as { last_success_at: string }).last_success_at;
  }
  const { data, error } = await supabaseAdmin.rpc('record_cron_job_success', {
    p_job_key: jobKey,
    p_counts: counts,
  });

  if (error || typeof data !== 'string') {
    throw new Error(
      `Failed to record cron job success for ${jobKey}: ${error?.message ?? 'no timestamp returned'}`
    );
  }
  return data;
}

/**
 * Read freshness for each expected job. A missing row counts as stale, so a job
 * that never succeeded fails the check instead of disappearing from it.
 */
export async function getCronJobHealth(
  now: Date = new Date(),
  expectedKeys: readonly CronJobKey[] = EXPECTED_CRON_JOB_KEYS,
  maxAgeMinutesByJob: Partial<Record<CronJobKey, number>> = CRON_JOB_STALENESS_MINUTES
): Promise<ICronJobHealth[]> {
  const db = configuredApplicationDatabase('APP_HEALTH_ON_D1');
  const { data, error } = db
    ? {
        data: (
          await db.batch([db.prepare('SELECT job_key,last_success_at,counts FROM cron_job_health')])
        )[0].results as { job_key: string; last_success_at: string; counts: string }[],
        error: null,
      }
    : await supabaseAdmin.from('cron_job_health').select('job_key,last_success_at,counts');

  if (error) {
    throw new Error(`Failed to read cron job health: ${error.message}`);
  }

  const rows = new Map<string, { lastSuccessAt: string; counts: Record<string, unknown> }>();
  for (const row of data ?? []) {
    rows.set(row.job_key as string, {
      lastSuccessAt: row.last_success_at as string,
      counts: (db ? JSON.parse(row.counts) : (row.counts ?? {})) as Record<string, unknown>,
    });
  }

  return expectedKeys.map(jobKey => {
    const row = rows.get(jobKey);
    const lastSuccessAt = row?.lastSuccessAt ?? null;
    const maxAgeMinutes = maxAgeMinutesByJob[jobKey] ?? CRON_JOB_STALENESS_MINUTES[jobKey];
    const cutoff = now.getTime() - maxAgeMinutes * 60_000;
    const stale = lastSuccessAt === null || new Date(lastSuccessAt).getTime() < cutoff;
    return { jobKey, lastSuccessAt, counts: row?.counts ?? {}, stale };
  });
}
