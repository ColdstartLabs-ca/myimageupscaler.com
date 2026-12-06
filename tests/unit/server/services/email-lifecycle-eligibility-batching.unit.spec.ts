import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSqliteD1, type ISqliteD1 } from '../../../helpers/d1-sqlite';
import { EmailLifecycleService } from '@server/services/email-lifecycle.service';

/**
 * The daily eligibility scan runs inside a Cloudflare Worker, where every database round-trip
 * counts against the request budget. These tests run the real D1 SQL against an in-memory
 * database and pin the batched query shape: a constant number of round-trips regardless of the
 * number of profiles scanned.
 */

const PROFILE_COUNT = 40;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const d1 = vi.hoisted(() => ({ current: null as unknown as { database: unknown } }));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: { APP_DB: d1.current.database } }),
}));

vi.mock('@shared/config/env', () => ({
  serverEnv: { BASE_URL: 'http://localhost:3000', CRON_SECRET: 'test-secret' },
}));

vi.mock('@server/analytics', () => ({ trackServerEvent: vi.fn().mockResolvedValue(true) }));

vi.mock('@server/services/email.service', () => ({
  getEmailService: () => ({ send: vi.fn() }),
}));

vi.mock('@server/services/email-content-recommendation.service', () => ({
  getEmailContentRecommendationService: () => ({
    recommendForIntent: vi.fn().mockResolvedValue({
      title: 'Guide',
      description: 'How to',
      url: '/blog/guide',
      slug: 'guide',
      productCtaUrl: '/upscale',
      productCtaLabel: 'Try it',
    }),
  }),
}));

vi.mock('@server/services/revenue-recovery.service', () => ({
  getRevenueRecoveryService: () => ({
    queueEligibleRecoveryEmails: vi.fn().mockResolvedValue({
      scanned: 0,
      eligible: 0,
      queued: 0,
      skippedPurchased: 0,
      skippedMissingEmail: 0,
      suppressionsRecorded: 0,
      suppressionsReused: 0,
      dryRun: true,
      byAudience: {},
    }),
  }),
}));

let sqlite: ISqliteD1;
let batchCalls: number;
let scannedBatches: string[][];

/** Wraps the in-memory binding to count round-trips and record every scanned user id. */
function instrument(inner: ISqliteD1) {
  batchCalls = 0;
  scannedBatches = [];
  d1.current = {
    database: {
      prepare: inner.database.prepare.bind(inner.database),
      batch: (statements: Array<{ sql: string; values: unknown[] }>) => {
        batchCalls++;
        for (const statement of statements) {
          if (statement.sql.includes('json_each(?) owners')) {
            scannedBatches.push(JSON.parse(String(statement.values[0])) as string[]);
          }
        }
        return inner.database.batch(statements as never);
      },
    },
  };
}

function seedProfiles(count: number, options: { withEmail: boolean }) {
  // Staggered around 10 days old: old enough for the "no upload in 3 days" campaign,
  // young enough to stay out of the 14-day win-back branch. Distinct timestamps make
  // scan ordering observable. Index 0 is the oldest.
  const now = Date.now();
  for (let index = 0; index < count; index++) {
    const id = `user_${index}`;
    const createdAt = new Date(now - (10 * 24 + count - index) * HOUR_MS).toISOString();
    sqlite.all(
      `INSERT INTO profiles (id, role, created_at, updated_at) VALUES (?, 'user', ?, ?)`,
      id,
      createdAt,
      createdAt
    );
    sqlite.all(
      `INSERT INTO credit_balance_projection (user_id, seq, subscription, purchased)
       VALUES (?, 1, 0, 0)`,
      id
    );
    if (options.withEmail) {
      sqlite.all(
        `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
         VALUES (?, 'Ada', ?, 1, ?, ?)`,
        id,
        `${id}@example.com`,
        createdAt,
        createdAt
      );
    }
  }
}

function seedCompletedJob(userId: string, completedAt: string, processingMode: string) {
  sqlite.all(
    `INSERT INTO processing_jobs
       (id, user_id, status, input_image_path, processing_mode, created_at, completed_at, updated_at)
     VALUES (?, ?, 'completed', 'input.png', ?, ?, ?, ?)`,
    crypto.randomUUID(),
    userId,
    processingMode,
    completedAt,
    completedAt,
    completedAt
  );
}

function scannedUserIds(): string[] {
  return [...new Set(scannedBatches.flat())];
}

describe('queueDailyEligibilityDetailed batching', () => {
  beforeEach(() => {
    sqlite = createSqliteD1();
    instrument(sqlite);
    seedProfiles(PROFILE_COUNT, { withEmail: true });
  });

  afterEach(() => {
    sqlite.close();
  });

  it('reads the profiles and every signal in a constant number of round-trips', async () => {
    const service = new EmailLifecycleService();
    await service.queueDailyEligibilityDetailed({ dryRun: true, limit: PROFILE_COUNT });

    // Newest slice + total count, the rotating slice, and one joined signal read.
    expect(batchCalls).toBeLessThanOrEqual(3);
    expect(batchCalls).toBeLessThan(PROFILE_COUNT);
  });

  it('resolves each recipient email in the same read as the other signals', async () => {
    const service = new EmailLifecycleService();
    await service.queueDailyEligibilityDetailed({ dryRun: true, limit: PROFILE_COUNT });

    expect(scannedBatches).toHaveLength(1);
    expect(new Set(scannedBatches[0]).size).toBe(scannedBatches[0].length);
  });

  it('still classifies every profile from the batched signals', async () => {
    // user_0 uploaded 30 days ago and bought credits; the rest never uploaded.
    seedCompletedJob('user_0', new Date(Date.now() - 30 * DAY_MS).toISOString(), 'portrait');
    sqlite.all(
      `INSERT INTO credit_transactions (id, user_id, amount, type, created_at)
       VALUES ('purchase-0', 'user_0', 50, 'purchase', ?)`,
      new Date().toISOString()
    );

    const service = new EmailLifecycleService();
    const result = await service.queueDailyEligibilityDetailed({
      dryRun: true,
      limit: PROFILE_COUNT,
    });

    // 39 never-uploaded profiles get signup-no-upload-3d-blog; user_0 is a former buyer
    // idle 30 days (win-back at 45d does not apply yet) and gets the portrait blog nudge.
    expect(result.lifecycleQueued).toBe(PROFILE_COUNT);
  });

  it('uses the newest completed job per user when several exist', async () => {
    sqlite.close();
    sqlite = createSqliteD1();
    instrument(sqlite);
    seedProfiles(1, { withEmail: true });
    seedCompletedJob('user_0', new Date(Date.now() - 90 * DAY_MS).toISOString(), 'product');
    seedCompletedJob('user_0', new Date(Date.now() - 3 * DAY_MS).toISOString(), 'portrait');

    const service = new EmailLifecycleService();
    const result = await service.queueDailyEligibilityDetailed({ dryRun: true, limit: 1 });

    // Newest job is 3 days old and portrait -> the face-restore blog nudge only.
    // Falling back to the 90-day-old job would additionally trigger winback-free-7d.
    expect(result.lifecycleQueued).toBe(1);
  });
});

describe('queueDailyEligibilityDetailed scan window', () => {
  const TOTAL_PROFILES = 200;
  const SCAN_LIMIT = 20;
  const BASE = Date.parse('2026-08-29T00:00:00.000Z');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BASE);
    sqlite = createSqliteD1();
    instrument(sqlite);
    seedProfiles(TOTAL_PROFILES, { withEmail: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    sqlite.close();
  });

  it('scans the newest profiles so age-gated signup campaigns can reach them', async () => {
    const service = new EmailLifecycleService();
    await service.queueDailyEligibilityDetailed({ dryRun: true, limit: SCAN_LIMIT });

    // Scanning oldest-first only ever reached accounts far past every signup window,
    // which is why signup-no-upload-* never sent.
    expect(scannedUserIds()).toContain(`user_${TOTAL_PROFILES - 1}`);
  });

  it('never scans more profiles than the limit, so send volume stays flat', async () => {
    const service = new EmailLifecycleService();
    await service.queueDailyEligibilityDetailed({ dryRun: true, limit: SCAN_LIMIT });

    expect(scannedUserIds().length).toBeLessThanOrEqual(SCAN_LIMIT);
  });

  it('advances the rotating window between hourly runs', async () => {
    const service = new EmailLifecycleService();

    await service.queueDailyEligibilityDetailed({ dryRun: true, limit: SCAN_LIMIT });
    const firstRun = scannedUserIds();

    scannedBatches = [];
    vi.setSystemTime(BASE + HOUR_MS);
    await service.queueDailyEligibilityDetailed({ dryRun: true, limit: SCAN_LIMIT });
    const secondRun = scannedUserIds();

    // The newest slice is intentionally re-scanned; the rotating half must move on.
    const carriedOver = firstRun.filter(id => secondRun.includes(id));
    expect(carriedOver.length).toBeLessThan(firstRun.length);
    expect(secondRun.some(id => !firstRun.includes(id))).toBe(true);
  });

  it('reaches profiles outside the newest slice within a full rotation', async () => {
    const service = new EmailLifecycleService();
    const seen = new Set<string>();

    for (let run = 0; run < TOTAL_PROFILES; run++) {
      scannedBatches = [];
      vi.setSystemTime(BASE + run * HOUR_MS);
      await service.queueDailyEligibilityDetailed({ dryRun: true, limit: SCAN_LIMIT });
      scannedUserIds().forEach(id => seen.add(id));
    }

    // The old oldest-25 window left 26,632 of 26,657 production profiles unreachable.
    expect(seen.size).toBe(TOTAL_PROFILES);
  });
});
