import { beforeEach, describe, expect, it, vi } from 'vitest';

// vitest.setup.tsx mocks dayjs and dayjs/plugin/utc globally, and that mock's
// format('YYYY-MM-DD') always derives the UTC date. That mask hides the
// local-time day boundary bug, so this file uses the real date library.
vi.unmock('dayjs');
vi.unmock('dayjs/plugin/utc');

const mocks = vi.hoisted(() => ({
  configuredApplicationDatabase: vi.fn(),
  send: vi.fn(),
  getCronJobHealth: vi.fn(),
  measureR2AccountPayloadBytes: vi.fn(),
}));

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: mocks.configuredApplicationDatabase,
}));
vi.mock('@server/services/email.service', () => ({
  getEmailService: () => ({ send: mocks.send }),
}));
vi.mock('@server/services/cronHealth.service', () => ({
  getCronJobHealth: mocks.getCronJobHealth,
}));
vi.mock('@server/services/r2-quota-metrics.service', () => ({
  measureR2AccountPayloadBytes: mocks.measureR2AccountPayloadBytes,
}));
vi.mock('@shared/config/env', () => ({
  serverEnv: { PROVIDER_ALERT_EMAIL: 'alerts@example.com' },
}));

import {
  computeDaysLeft,
  computeGrowthBytesPerDay,
  computeUtilization,
  runDailyQuotaGuard,
  QUOTA_ALERT_THRESHOLD,
} from '@server/services/quotaGuard.service';

const D1_BUDGET_BYTES = 10_000_000_000;
const prepare = (sql: string) => ({ sql, bind: (...values: unknown[]) => ({ sql, values }) });

interface ID1Fixture {
  sizeAfter?: number | null;
  samples?: Array<{ day: string; databaseBytes: number; r2Bytes: number | null }>;
}

/** Fake D1 binding: the first batch measures the size, the second persists and reads samples. */
function useD1({ sizeAfter = 1_000, samples = [] }: ID1Fixture = {}) {
  const batch = vi
    .fn()
    .mockResolvedValueOnce([{ meta: sizeAfter === null ? {} : { size_after: sizeAfter } }])
    .mockResolvedValueOnce([{}, { results: samples }]);
  mocks.configuredApplicationDatabase.mockReturnValue({ prepare, batch });
  return batch;
}

describe('quota guard math', () => {
  it('computes utilization against the budget', () => {
    expect(computeUtilization(0, 100)).toBe(0);
    expect(computeUtilization(50, 100)).toBe(0.5);
    expect(computeUtilization(80, 100)).toBe(QUOTA_ALERT_THRESHOLD);
    expect(() => computeUtilization(1, 0)).toThrow();
  });

  it('computes byte growth per day across the span', () => {
    expect(
      computeGrowthBytesPerDay([
        { day: '2026-09-01', bytes: 100 },
        { day: '2026-09-11', bytes: 1100 },
      ])
    ).toBe(100);
    expect(computeGrowthBytesPerDay([{ day: '2026-09-01', bytes: 100 }])).toBeNull();
    expect(
      computeGrowthBytesPerDay([
        { day: '2026-09-01', bytes: 100 },
        { day: '2026-09-01', bytes: 200 },
      ])
    ).toBeNull();
  });

  it('computes days left and treats non-positive growth as no runway limit', () => {
    expect(computeDaysLeft(0, 1000, 100)).toBe(10);
    expect(computeDaysLeft(950, 1000, 100)).toBe(1);
    expect(computeDaysLeft(1000, 1000, 100)).toBe(0);
    expect(computeDaysLeft(500, 1000, 0)).toBeNull();
    expect(computeDaysLeft(500, 1000, -5)).toBeNull();
  });
});

describe('runDailyQuotaGuard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.send.mockResolvedValue({ success: true });
    mocks.getCronJobHealth.mockResolvedValue([]);
    mocks.measureR2AccountPayloadBytes.mockResolvedValue(null);
  });

  it('alerts when the D1 database reaches the threshold and reports r2 as unmeasured', async () => {
    useD1({ sizeAfter: 8_100_000_000 });

    const result = await runDailyQuotaGuard(new Date('2026-10-10T02:00:00.000Z'));

    expect(result.day).toBe('2026-10-10');
    expect(result.alertCount).toBe(1);
    expect(result.alerted).toBe(true);
    expect(result.r2Measured).toBe(false);

    const database = result.resources.find(resource => resource.resource === 'database');
    expect(database?.measured).toBe(true);
    expect(database?.alert).toBe(true);
    expect(database?.budgetBytes).toBe(D1_BUDGET_BYTES);

    const r2 = result.resources.find(resource => resource.resource === 'r2');
    expect(r2?.measured).toBe(false);
    expect(r2?.alert).toBe(false);

    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'alerts@example.com', template: 'quota-guard-alert' })
    );
  });

  it('does not alert below the threshold', async () => {
    useD1({ sizeAfter: 100_000_000 });

    const result = await runDailyQuotaGuard(new Date('2026-10-10T02:00:00.000Z'));

    expect(result.alertCount).toBe(0);
    expect(result.alerted).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('alerts and includes stale cron jobs even when no byte resource is over budget', async () => {
    mocks.getCronJobHealth.mockResolvedValue([
      { jobKey: 'database-retention', lastSuccessAt: null, counts: {}, stale: true },
      { jobKey: 'upscale-input-cleanup', lastSuccessAt: null, counts: {}, stale: false },
    ]);
    useD1({ sizeAfter: 100_000_000 });

    const result = await runDailyQuotaGuard(new Date('2026-10-10T02:00:00.000Z'));

    expect(result.staleCronJobs).toEqual(['database-retention']);
    expect(result.alertCount).toBe(1);
    expect(result.alerted).toBe(true);
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ staleCronJobs: ['database-retention'] }),
      })
    );
  });

  it('fails closed before recording a sample when the D1 size is unavailable', async () => {
    const batch = useD1({ sizeAfter: null });

    await expect(runDailyQuotaGuard(new Date('2026-10-10T02:00:00.000Z'))).rejects.toThrow(
      'Failed to measure D1 database size'
    );
    expect(batch).toHaveBeenCalledOnce();
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

describe('runDailyQuotaGuard R2 measurement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.send.mockResolvedValue({ success: true });
    mocks.getCronJobHealth.mockResolvedValue([]);
    mocks.measureR2AccountPayloadBytes.mockResolvedValue(null);
  });

  it('alerts when measured R2 payload reaches 80% of budget', async () => {
    useD1({ sizeAfter: 100_000_000 });
    mocks.measureR2AccountPayloadBytes.mockResolvedValue(9_000_000_000);

    const result = await runDailyQuotaGuard(new Date('2026-10-10T02:00:00.000Z'));

    expect(result.r2Measured).toBe(true);
    const r2 = result.resources.find(resource => resource.resource === 'r2');
    expect(r2?.measured).toBe(true);
    expect(r2?.currentBytes).toBe(9_000_000_000);
    expect(r2?.alert).toBe(true);
    expect(result.alertCount).toBe(1);
    expect(mocks.send).toHaveBeenCalledOnce();
  });

  it('accepts a real measured zero as measured and does not alert', async () => {
    useD1({ sizeAfter: 100_000_000 });
    mocks.measureR2AccountPayloadBytes.mockResolvedValue(0);

    const result = await runDailyQuotaGuard(new Date('2026-10-10T02:00:00.000Z'));

    expect(result.r2Measured).toBe(true);
    const r2 = result.resources.find(resource => resource.resource === 'r2');
    expect(r2?.measured).toBe(true);
    expect(r2?.currentBytes).toBe(0);
    expect(r2?.alert).toBe(false);
    expect(result.alertCount).toBe(0);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('persists measured R2 bytes and computes growth from stored samples', async () => {
    mocks.measureR2AccountPayloadBytes.mockResolvedValue(5_000_000_000);
    const batch = useD1({
      sizeAfter: 100_000_000,
      samples: [
        { day: '2026-09-01', databaseBytes: 1, r2Bytes: 1_000 },
        { day: '2026-09-11', databaseBytes: 1, r2Bytes: 2_000 },
      ],
    });

    const result = await runDailyQuotaGuard(new Date('2026-10-10T02:00:00.000Z'));

    expect(result.r2Measured).toBe(true);
    const r2 = result.resources.find(resource => resource.resource === 'r2');
    expect(r2?.growthBytesPerDay).toBe(100);
    expect(batch.mock.calls[1][0][0].values).toEqual(['2026-10-10', 100_000_000, 5_000_000_000]);
  });
});

describe('runDailyQuotaGuard UTC day boundary (real dayjs)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.send.mockResolvedValue({ success: true });
    mocks.getCronJobHealth.mockResolvedValue([]);
    mocks.measureR2AccountPayloadBytes.mockResolvedValue(null);
  });

  // 2026-10-10T05:00:00Z is 2026-10-09 22:00 in America/Los_Angeles (UTC-7 in
  // October), so the local calendar date is one day behind the UTC date. Run
  // this suite with TZ=America/Los_Angeles to exercise the boundary.
  it('persists the UTC sample day when the local date is the previous day', async () => {
    const batch = useD1();

    const result = await runDailyQuotaGuard(new Date('2026-10-10T05:00:00.000Z'));

    expect(result.day).toBe('2026-10-10');
    expect(batch.mock.calls[1][0][0].values[0]).toBe('2026-10-10');
  });

  it('queries the 30-day window from the UTC date', async () => {
    const batch = useD1();

    // 2026-09-20T06:00:00Z is 2026-09-19 23:00 locally.
    await runDailyQuotaGuard(new Date('2026-09-20T06:00:00.000Z'));

    // 30 UTC days before 2026-09-20 is 2026-08-21.
    expect(batch.mock.calls[1][0][1].values).toEqual(['2026-08-21']);
  });
});

describe('Cloudflare quota guard', () => {
  const now = new Date('2026-12-04T02:00:00.000Z');

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.send.mockResolvedValue({ success: true });
    mocks.getCronJobHealth.mockResolvedValue([]);
    mocks.measureR2AccountPayloadBytes.mockResolvedValue(null);
  });

  it('samples the bound D1 database and retains the current R2 measurement on a missing retry', async () => {
    const batch = useD1({
      sizeAfter: 8_100_000_000,
      samples: [
        { day: '2026-12-03', databaseBytes: 8_000_000_000, r2Bytes: 125 },
        { day: '2026-12-04', databaseBytes: 8_100_000_000, r2Bytes: 150 },
      ],
    });
    const result = await runDailyQuotaGuard(now);
    expect(result.alerted).toBe(true);
    expect(result.r2Measured).toBe(false);
    expect(result.resources).toMatchObject([
      { resource: 'database', budgetBytes: 10_000_000_000, growthBytesPerDay: 100_000_000 },
      { resource: 'r2', measured: false },
    ]);
    expect(batch).toHaveBeenLastCalledWith([
      {
        sql: expect.stringMatching(/COALESCE\(excluded.r2_bytes/),
        values: ['2026-12-04', 8_100_000_000, null],
      },
      { sql: expect.stringContaining('quota_guard_cloudflare_samples'), values: ['2026-11-04'] },
    ]);
  });

  it('rejects unavailable D1 measurement before recording a sample', async () => {
    const batch = useD1({ sizeAfter: null });
    await expect(runDailyQuotaGuard(now)).rejects.toThrow('Failed to measure D1 database size');
    expect(batch).toHaveBeenCalledOnce();
  });
});
