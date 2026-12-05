import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  database: vi.fn(),
}));

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: mocks.database,
}));

import {
  CRON_JOB_KEYS,
  CRON_JOB_STALENESS_MINUTES,
  PAUSED_CRON_JOB_KEYS,
  getCronJobHealth,
  recordCronJobSuccess,
} from '@server/services/cronHealth.service';
import { PAUSED_CLEANUP_ENDPOINTS } from '../../../../workers/cron/index';

/** A D1 binding whose cron_job_health table holds `rows` (counts stored as JSON text). */
function healthRows(rows: Array<Record<string, unknown>>) {
  return {
    prepare: (sql: string) => ({ sql }),
    batch: async () => [
      { results: rows.map(row => ({ ...row, counts: JSON.stringify(row.counts ?? {}) })) },
    ],
  };
}

const NOW = new Date('2026-10-10T12:00:00.000Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

describe('cron job health expected jobs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.database.mockReturnValue(healthRows([]));
  });

  it('does not expect the obsolete upscale input cleanup job', async () => {
    const jobs = await getCronJobHealth(NOW);

    const keys = jobs.map(job => job.jobKey);
    expect(keys).not.toContain('upscale-input-cleanup');
    expect(keys).toEqual([CRON_JOB_KEYS.databaseRetention]);
  });

  it('does not expect a job the cron worker pauses', async () => {
    const jobs = await getCronJobHealth(NOW);

    expect(jobs.map(job => job.jobKey)).not.toContain(CRON_JOB_KEYS.galleryCleanup);
  });

  it('pauses exactly the health jobs whose endpoints the cron worker pauses', () => {
    const pausedByWorker = Object.values(CRON_JOB_KEYS).filter(key =>
      PAUSED_CLEANUP_ENDPOINTS.has(`/api/cron/${key}`)
    );

    expect([...PAUSED_CRON_JOB_KEYS].sort()).toEqual(pausedByWorker.sort());
  });

  it('ignores a stale row for a job that is no longer expected', async () => {
    mocks.database.mockReturnValue(
      healthRows([
        {
          job_key: 'upscale-input-cleanup',
          last_success_at: minutesAgo(500),
          counts: { deleted: 0, failed: 0 },
        },
      ])
    );

    const jobs = await getCronJobHealth(NOW);

    expect(jobs.map(job => job.jobKey)).not.toContain('upscale-input-cleanup');
  });
});

describe('cron job health staleness thresholds', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps a gallery row fresh at 25 hours and stale only past 26 hours', async () => {
    mocks.database.mockReturnValue(
      healthRows([
        {
          job_key: CRON_JOB_KEYS.galleryCleanup,
          last_success_at: minutesAgo(25 * 60),
          counts: {},
        },
      ])
    );

    const fresh = await getCronJobHealth(NOW, [CRON_JOB_KEYS.galleryCleanup]);
    expect(fresh.find(job => job.jobKey === CRON_JOB_KEYS.galleryCleanup)?.stale).toBe(false);

    mocks.database.mockReturnValue(
      healthRows([
        {
          job_key: CRON_JOB_KEYS.galleryCleanup,
          last_success_at: minutesAgo(26 * 60 + 1),
          counts: {},
        },
      ])
    );

    const stale = await getCronJobHealth(NOW, [CRON_JOB_KEYS.galleryCleanup]);
    expect(stale.find(job => job.jobKey === CRON_JOB_KEYS.galleryCleanup)?.stale).toBe(true);
  });

  it('keeps the database retention threshold at two hours', async () => {
    expect(CRON_JOB_STALENESS_MINUTES['database-retention']).toBe(120);

    mocks.database.mockReturnValue(
      healthRows([
        {
          job_key: CRON_JOB_KEYS.databaseRetention,
          last_success_at: minutesAgo(60),
          counts: {},
        },
      ])
    );
    const fresh = await getCronJobHealth(NOW);
    expect(fresh.find(job => job.jobKey === CRON_JOB_KEYS.databaseRetention)?.stale).toBe(false);

    mocks.database.mockReturnValue(
      healthRows([
        {
          job_key: CRON_JOB_KEYS.databaseRetention,
          last_success_at: minutesAgo(130),
          counts: {},
        },
      ])
    );
    const stale = await getCronJobHealth(NOW);
    expect(stale.find(job => job.jobKey === CRON_JOB_KEYS.databaseRetention)?.stale).toBe(true);
  });

  it('treats a missing row as stale', async () => {
    mocks.database.mockReturnValue(healthRows([]));

    const jobs = await getCronJobHealth(NOW);

    expect(jobs).toHaveLength(1);
    expect(jobs.every(job => job.stale)).toBe(true);
  });
});

describe('recordCronJobSuccess', () => {
  it('upserts the success marker and returns the stored timestamp', async () => {
    const bind = vi.fn((...values: unknown[]) => ({ values }));
    const prepare = vi.fn(() => ({ bind }));
    const batch = vi
      .fn()
      .mockResolvedValue([{ results: [{ last_success_at: '2026-10-10T12:00:00.000Z' }] }]);
    mocks.database.mockReturnValue({ prepare, batch });

    await expect(
      recordCronJobSuccess(CRON_JOB_KEYS.databaseRetention, { deleted: 3 })
    ).resolves.toBe('2026-10-10T12:00:00.000Z');
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO cron_job_health'));
    expect(bind).toHaveBeenCalledWith('database-retention', JSON.stringify({ deleted: 3 }));
  });
});
