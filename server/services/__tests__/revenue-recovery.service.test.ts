import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RevenueRecoveryService } from '@server/services/revenue-recovery.service';

const mocks = vi.hoisted(() => ({
  capture: vi.fn(),
  convert: vi.fn(),
  expire: vi.fn(),
  readActive: vi.fn(),
  readPreferences: vi.fn(),
}));

vi.mock('@server/cloudflare/revenue-recovery-intents', () => ({
  captureRecoveryIntent: mocks.capture,
  convertRecoveryIntents: mocks.convert,
  expireD1RecoveryIntents: mocks.expire,
  readActiveD1RecoveryIntents: mocks.readActive,
}));
vi.mock('@server/cloudflare/email-preferences', () => ({
  readEmailPreferences: mocks.readPreferences,
}));
vi.mock('@shared/config/env', () => ({
  serverEnv: { RECOVERY_EMAILS_ENABLED: true },
}));

const queueLifecycleEmail = vi.fn();
const cancelPendingForUser = vi.fn();

/** Rows the fake D1 returns for each statement the service prepares itself. */
const d1 = {
  verifiedUsers: new Map<string, { userId: string; email: string }>(),
  profiles: new Set<string>(),
  usersByEmail: [] as Array<{ userId: string; email: string; emailVerified: number }>,
  purchasers: new Set<string>(),
  pendingQueueUsers: new Set<string>(),
  higherPriorityRows: [] as Array<{ id: string }>,
  highUsageProfiles: [] as Array<Record<string, unknown>>,
  statements: [] as Array<{ sql: string; values: unknown[] }>,
};

function answer(rawSql: string, values: unknown[]): Array<Record<string, unknown>> {
  const sql = rawSql.replace(/\s+/g, ' ');
  if (sql.includes('FROM "user" WHERE id = ?')) {
    const user = d1.verifiedUsers.get(String(values[0]));
    return user ? [user] : [];
  }
  if (sql.includes('lower(u.email) = ?')) return d1.usersByEmail;
  if (sql.startsWith('SELECT id FROM profiles WHERE id = ?')) {
    return d1.profiles.has(String(values[0])) ? [{ id: values[0] }] : [];
  }
  if (sql.includes('FROM credit_transactions')) {
    return d1.purchasers.has(String(values[0])) ? [{ 1: 1 }] : [];
  }
  if (sql.includes("status = 'pending' LIMIT 1")) {
    return d1.pendingQueueUsers.has(String(values[0])) ? [{ 1: 1 }] : [];
  }
  if (sql.includes('campaign_key IN (SELECT value FROM json_each(?))'))
    return d1.higherPriorityRows;
  if (sql.includes('credit_balance_projection')) return d1.highUsageProfiles;
  return [];
}

const database = {
  prepare: (sql: string) => ({
    bind: (...values: unknown[]) => {
      d1.statements.push({ sql, values });
      return { sql, values };
    },
  }),
  batch: async (statements: Array<{ sql: string; values: unknown[] }>) =>
    statements.map(({ sql, values }) => ({ results: answer(sql, values) })),
};

vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => database,
}));

function service() {
  return new RevenueRecoveryService({
    amplitudeService: { downloadCohortMembers: vi.fn() } as never,
    lifecycleService: { queueLifecycleEmail, cancelPendingForUser } as never,
  });
}

function serviceWithCohort(members: unknown[]) {
  return new RevenueRecoveryService({
    amplitudeService: { downloadCohortMembers: vi.fn().mockResolvedValue(members) } as never,
    lifecycleService: { queueLifecycleEmail } as never,
  });
}

const dayAgo = () => new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();

describe('RevenueRecoveryService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    d1.verifiedUsers = new Map([
      ['user_1', { userId: 'user_1', email: 'user@example.com' }],
      ['user_2', { userId: 'user_2', email: 'user_2@example.com' }],
    ]);
    d1.profiles = new Set(['user_1', 'user_2']);
    d1.usersByEmail = [];
    d1.purchasers = new Set();
    d1.pendingQueueUsers = new Set();
    d1.higherPriorityRows = [];
    d1.highUsageProfiles = [];
    d1.statements = [];
    mocks.capture.mockResolvedValue(true);
    mocks.convert.mockResolvedValue(1);
    mocks.expire.mockResolvedValue(undefined);
    mocks.readActive.mockResolvedValue([]);
    mocks.readPreferences.mockResolvedValue({ marketing_emails: true });
    queueLifecycleEmail.mockResolvedValue({ queued: true, skipped: false, queueId: 'queue_1' });
    cancelPendingForUser.mockResolvedValue(1);
  });

  it('should upsert imported checkout abandoners without duplicate queue rows', async () => {
    const result = await serviceWithCohort([
      { userId: 'user_1', email: 'user@example.com', raw: {} },
      { userId: 'user_1', email: 'user@example.com', raw: {} },
    ]).importAmplitudeCohort({
      cohortId: 'i1u84c2g',
      audienceKey: 'checkout_abandoner',
      dryRun: false,
    });

    expect(result).toMatchObject({
      totalMembers: 2,
      matchedProfiles: 2,
      upsertedIntents: 1,
      queuedEmails: 1,
      duplicatePending: 1,
    });
    expect(mocks.capture).toHaveBeenCalledTimes(1);
    expect(mocks.capture).toHaveBeenCalledWith(
      database,
      expect.objectContaining({
        userId: 'user_1',
        audienceKey: 'checkout_abandoner',
        source: 'amplitude_cohort',
        sourceId: 'i1u84c2g',
      }),
      expect.any(Date)
    );
    expect(queueLifecycleEmail).toHaveBeenCalledTimes(1);
    expect(queueLifecycleEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignKey: 'checkout-abandoned-24h',
        userId: 'user_1',
        recipientEmail: 'user@example.com',
        templateData: expect.objectContaining({
          ctaUrl: '/pricing?intent=checkout_abandoner&recovery=checkout-abandoned',
          recoveryAudience: 'checkout_abandoner',
        }),
        metadata: expect.objectContaining({
          cta_destination: '/pricing?intent=checkout_abandoner&recovery=checkout-abandoned',
        }),
      })
    );
  });

  it('resolves a verified D1 cohort member by email and queues through the native consent path', async () => {
    d1.usersByEmail = [{ userId: 'user_1', email: 'user@example.com', emailVerified: 1 }];

    const result = await serviceWithCohort([
      { email: 'USER@example.com', raw: {} },
    ]).importAmplitudeCohort({
      cohortId: 'fixture',
      audienceKey: 'checkout_abandoner',
      dryRun: false,
    });

    expect(result).toMatchObject({ matchedProfiles: 1, upsertedIntents: 1, queuedEmails: 1 });
    expect(d1.statements[0].values).toEqual(['user@example.com']);
    expect(queueLifecycleEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        recoveryAudience: 'checkout_abandoner',
        recipientEmail: 'user@example.com',
      })
    );
  });

  it('does not match a cohort email that belongs to an unverified account', async () => {
    d1.usersByEmail = [{ userId: 'user_1', email: 'user@example.com', emailVerified: 0 }];

    const result = await serviceWithCohort([
      { email: 'user@example.com', raw: {} },
    ]).importAmplitudeCohort({
      cohortId: 'fixture',
      audienceKey: 'checkout_abandoner',
      dryRun: false,
    });

    expect(result).toMatchObject({ unmatched: 1, upsertedIntents: 0, queuedEmails: 0 });
    expect(queueLifecycleEmail).not.toHaveBeenCalled();
  });

  it('should not persist rows during dry run', async () => {
    const result = await serviceWithCohort([
      { userId: 'user_1', email: 'user@example.com', raw: {} },
    ]).importAmplitudeCohort({
      cohortId: 'o4y4ltj8',
      audienceKey: 'upgrade_click_no_purchase',
      dryRun: true,
    });

    expect(result).toMatchObject({
      dryRun: true,
      totalMembers: 1,
      matchedProfiles: 1,
      upsertedIntents: 0,
      queuedEmails: 0,
    });
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(queueLifecycleEmail).not.toHaveBeenCalled();
  });

  it('should skip cohort members who already purchased', async () => {
    d1.purchasers.add('user_1');

    const result = await serviceWithCohort([
      { userId: 'user_1', email: 'user@example.com', raw: {} },
    ]).importAmplitudeCohort({
      cohortId: 'fixture',
      audienceKey: 'checkout_abandoner',
      dryRun: false,
    });

    expect(result).toMatchObject({ alreadyPurchased: 1, upsertedIntents: 0, queuedEmails: 0 });
  });

  it('should capture authenticated checkout analytics as first-party recovery intent', async () => {
    const captured = await service().captureAnalyticsIntent({
      userId: 'user_1',
      eventName: 'checkout_opened',
      sessionId: 'session_123',
      properties: {
        priceId: 'price_medium',
        selectedType: 'pack',
        selectedKey: 'medium',
        pricingRegion: 'standard',
      },
    });

    expect(captured).toBe(true);
    expect(mocks.capture).toHaveBeenCalledTimes(1);
    expect(mocks.capture).toHaveBeenCalledWith(
      database,
      expect.objectContaining({
        userId: 'user_1',
        audienceKey: 'checkout_abandoner',
        source: 'first_party_event',
        sourceId: 'session_123',
        priceId: 'price_medium',
        purchaseType: 'credit_pack',
        selectedKey: 'medium',
        pricingRegion: 'standard',
        identityVerifiedAt: expect.any(String),
        consentBasis: 'email_preferences.marketing_emails',
        sourceSurface: 'analytics_event',
        expiresAt: expect.any(String),
      }),
      expect.any(Date)
    );
  });

  it('should not persist recovery intent for an unverified identity', async () => {
    d1.verifiedUsers.delete('user_1');

    await expect(
      service().captureAnalyticsIntent({
        userId: 'user_1',
        eventName: 'checkout_abandoned',
        properties: { sourceSurface: 'purchase_modal' },
      })
    ).resolves.toBe(false);

    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it('should not persist or queue recovery without marketing consent', async () => {
    mocks.readPreferences.mockResolvedValue({ marketing_emails: false });

    await expect(
      service().captureAnalyticsIntent({
        userId: 'user_1',
        eventName: 'checkout_abandoned',
        properties: {},
      })
    ).resolves.toBe(false);

    expect(mocks.capture).not.toHaveBeenCalled();
    expect(queueLifecycleEmail).not.toHaveBeenCalled();
  });

  it('should ignore anonymous analytics and non-credit-wall dismissals', async () => {
    await expect(
      service().captureAnalyticsIntent({ eventName: 'checkout_opened', properties: {} })
    ).resolves.toBe(false);

    await expect(
      service().captureAnalyticsIntent({
        userId: 'user_1',
        eventName: 'upgrade_prompt_dismissed',
        properties: { trigger: 'pricing_page' },
      })
    ).resolves.toBe(false);

    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it('should mark recovery intents converted and cancel pending recovery emails in D1', async () => {
    const converted = await service().markUserConverted({
      userId: 'user_1',
      purchaseType: 'credit_pack',
      stripeCheckoutSessionId: 'cs_test_123',
      amountCents: 1499,
      packKey: 'medium',
    });

    expect(converted).toBe(1);
    expect(mocks.convert).toHaveBeenCalledWith(
      database,
      'user_1',
      {
        purchase_type: 'credit_pack',
        stripe_checkout_session_id: 'cs_test_123',
        amount_cents: 1499,
        plan_key: undefined,
        pack_key: 'medium',
      },
      [
        'checkout-abandoned-24h',
        'upgrade-click-no-purchase-24h',
        'credit-wall-dismissed-48h',
        'high-usage-free-user',
      ],
      expect.any(Date)
    );
  });

  it('should queue credit wall recovery after delay when no purchase exists', async () => {
    mocks.readActive.mockResolvedValue([
      {
        user_id: 'user_1',
        audience_key: 'credit_wall_dismissed',
        source: 'first_party_event',
        source_id: 'session_1',
        last_seen_at: dayAgo(),
        selected_key: 'small-pack',
        trigger: 'insufficient_credits',
      },
    ]);

    const result = await service().queueEligibleRecoveryEmails({ dryRun: false, limit: 10 });

    expect(result).toMatchObject({
      scanned: 1,
      eligible: 1,
      queued: 1,
      byAudience: { credit_wall_dismissed: { scanned: 1, eligible: 1, queued: 1 } },
    });
    expect(mocks.expire).toHaveBeenCalledTimes(1);
    expect(queueLifecycleEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignKey: 'credit-wall-dismissed-48h',
        userId: 'user_1',
        recipientEmail: 'user@example.com',
        metadata: expect.objectContaining({
          audience_key: 'credit_wall_dismissed',
          cta_destination:
            '/pricing?intent=credit_wall_dismissed&recovery=credit-wall&trigger=insufficient_credits',
        }),
        templateData: expect.objectContaining({
          ctaUrl:
            '/pricing?intent=credit_wall_dismissed&recovery=credit-wall&trigger=insufficient_credits',
        }),
      })
    );
  });

  it('should not queue recovery before the audience delay has passed', async () => {
    mocks.readActive.mockResolvedValue([
      {
        user_id: 'user_1',
        audience_key: 'credit_wall_dismissed',
        source: 'first_party_event',
        last_seen_at: new Date().toISOString(),
      },
    ]);

    const result = await service().queueEligibleRecoveryEmails({ dryRun: false, limit: 10 });

    expect(result).toMatchObject({ scanned: 1, eligible: 0, queued: 0 });
    expect(queueLifecycleEmail).not.toHaveBeenCalled();
  });

  it('should skip users who purchased since the intent was captured', async () => {
    d1.purchasers.add('user_1');
    mocks.readActive.mockResolvedValue([
      {
        user_id: 'user_1',
        audience_key: 'credit_wall_dismissed',
        source: 'first_party_event',
        last_seen_at: dayAgo(),
      },
    ]);

    const result = await service().queueEligibleRecoveryEmails({ dryRun: false, limit: 10 });

    expect(result).toMatchObject({ skippedPurchased: 1, queued: 0 });
    expect(queueLifecycleEmail).not.toHaveBeenCalled();
  });

  it('should report reused suppression audits in recovery eligibility totals', async () => {
    mocks.readActive.mockResolvedValue([
      {
        user_id: 'user_1',
        audience_key: 'credit_wall_dismissed',
        source: 'first_party_event',
        source_id: 'session_1',
        last_seen_at: dayAgo(),
      },
    ]);
    queueLifecycleEmail.mockResolvedValueOnce({
      queued: false,
      skipped: true,
      reason: 'suppressed_preference',
      queueId: 'existing-suppression',
      suppressionRecorded: false,
    });

    const result = await service().queueEligibleRecoveryEmails({ dryRun: false, limit: 10 });

    expect(result).toMatchObject({ queued: 0, suppressionsRecorded: 0, suppressionsReused: 1 });
  });

  it('should include selected plan and trigger context in upgrade recovery CTA destinations', async () => {
    mocks.readActive.mockResolvedValue([
      {
        user_id: 'user_1',
        audience_key: 'upgrade_click_no_purchase',
        source: 'first_party_event',
        source_id: 'session_1',
        selected_key: 'pro',
        trigger: 'credit_wall_modal',
        purchase_type: 'subscription',
        last_seen_at: dayAgo(),
      },
    ]);

    const result = await service().queueEligibleRecoveryEmails({ dryRun: false, limit: 10 });

    expect(result.queued).toBe(1);
    expect(queueLifecycleEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignKey: 'upgrade-click-no-purchase-24h',
        templateData: expect.objectContaining({
          ctaUrl:
            '/pricing?intent=upgrade_click_no_purchase&recovery=upgrade-click&trigger=credit_wall_modal&selected=pro',
        }),
        metadata: expect.objectContaining({
          cta_destination:
            '/pricing?intent=upgrade_click_no_purchase&recovery=upgrade-click&trigger=credit_wall_modal&selected=pro',
        }),
      })
    );
  });

  it('should suppress high usage free email when checkout recovery is pending', async () => {
    mocks.readActive.mockResolvedValue([
      {
        user_id: 'user_2',
        audience_key: 'high_usage_free_user',
        source: 'profile_credit_scan',
        last_seen_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      },
    ]);
    d1.higherPriorityRows = [{ id: 'pending_checkout_recovery' }];

    const result = await service().queueEligibleRecoveryEmails({ dryRun: false, limit: 10 });

    expect(result).toMatchObject({
      scanned: 1,
      eligible: 0,
      queued: 0,
      skippedPriority: 1,
      byAudience: {
        high_usage_free_user: { scanned: 1, eligible: 0, queued: 0, skippedPriority: 1 },
      },
    });
    expect(queueLifecycleEmail).not.toHaveBeenCalled();
  });

  it('should skip an eligible user who has no verified email or marketing consent', async () => {
    mocks.readPreferences.mockResolvedValue({ marketing_emails: false });
    mocks.readActive.mockResolvedValue([
      {
        user_id: 'user_1',
        audience_key: 'credit_wall_dismissed',
        source: 'first_party_event',
        last_seen_at: dayAgo(),
      },
    ]);

    const result = await service().queueEligibleRecoveryEmails({ dryRun: false, limit: 10 });

    expect(result).toMatchObject({ skippedMissingEmail: 1, queued: 0 });
    expect(queueLifecycleEmail).not.toHaveBeenCalled();
  });
});
