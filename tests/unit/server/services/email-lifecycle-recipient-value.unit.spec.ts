import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailLifecycleService } from '@server/services/email-lifecycle.service';

const sendMock = vi.hoisted(() => vi.fn());
const healthStop = vi.hoisted(() => ({ value: false }));
const healthSince = vi.hoisted(() => [] as string[]);
const delivery = vi.hoisted(() => ({
  lifecycleHealthStops: vi.fn(),
  readDueLifecycleRows: vi.fn(),
  readLifecycleQueueHealth: vi.fn(),
  claimLifecycleDelivery: vi.fn(),
  beginLifecycleDelivery: vi.fn(),
  finishLifecycleDelivery: vi.fn(),
  cancelExpiredLifecycleRows: vi.fn(),
  readLifecycleSuppressionHistory: vi.fn(),
}));
const queueHealthRows = vi.hoisted(
  () =>
    [
      {
        pending_count: 20,
        overdue_count: 12,
        eligible_count: 0,
        held_count: 8,
        unclassified_count: 0,
        oldest_pending_scheduled_for: '2026-07-10T00:00:00.000Z',
      },
    ] as Array<Record<string, unknown>>
);
const dueRows = vi.hoisted(() => [
  {
    id: 'queue-high',
    campaign_key: 'campaign-high',
    user_id: 'user-high',
    recipient_email: 'high@example.com',
    scheduled_for: '2026-07-10T00:00:00.000Z',
    created_at: '2026-07-10T00:00:00.000Z',
    status: 'pending',
    template_data: {},
    metadata: {},
    recipient_value_score: 120,
    recipient_value_band: 'high',
    recipient_value_decision: 'keep_high',
    recipient_value_policy_version: 'v1',
    campaign_name: 'High campaign',
    campaign_category: 'revenue_recovery',
    campaign_template_name: 'checkout-recovery',
    campaign_email_type: 'marketing',
    campaign_preference_key: 'marketing_emails',
    campaign_enabled: true,
    campaign_cooldown_days: 7,
    campaign_priority: 'revenue_critical',
    campaign_sort_priority: 100,
  },
  {
    id: 'queue-medium',
    campaign_key: 'campaign-medium',
    user_id: 'user-medium',
    recipient_email: 'medium@example.com',
    scheduled_for: '2026-07-10T00:00:00.000Z',
    created_at: '2026-07-10T00:00:00.000Z',
    status: 'pending',
    template_data: {},
    metadata: {},
    recipient_value_score: 50,
    recipient_value_band: 'medium',
    recipient_value_decision: 'keep_medium',
    recipient_value_policy_version: 'v1',
    campaign_name: 'Medium campaign',
    campaign_category: 'product_lifecycle',
    campaign_template_name: 'feature-reminder',
    campaign_email_type: 'marketing',
    campaign_preference_key: 'product_updates',
    campaign_enabled: true,
    campaign_cooldown_days: 7,
    campaign_priority: 'lifecycle',
    campaign_sort_priority: 70,
  },
  {
    id: 'queue-held',
    campaign_key: 'campaign-held',
    user_id: 'user-held',
    recipient_email: 'held@example.com',
    scheduled_for: '2026-07-10T00:00:00.000Z',
    created_at: '2026-07-10T00:00:00.000Z',
    status: 'pending',
    template_data: {},
    metadata: {},
    recipient_value_score: 20,
    recipient_value_band: 'experiment',
    recipient_value_decision: 'hold_experiment',
    recipient_value_policy_version: 'v1',
    campaign_name: 'Held campaign',
    campaign_category: 'blog_education',
    campaign_template_name: 'blog-education',
    campaign_email_type: 'marketing',
    campaign_preference_key: 'marketing_emails',
    campaign_enabled: true,
    campaign_cooldown_days: 14,
    campaign_priority: 'education',
    campaign_sort_priority: 40,
  },
  {
    id: 'queue-cancel',
    campaign_key: 'campaign-cancel',
    user_id: 'user-cancel',
    recipient_email: 'cancel@example.com',
    scheduled_for: '2026-07-10T00:00:00.000Z',
    created_at: '2026-07-10T00:00:00.000Z',
    status: 'pending',
    template_data: {},
    metadata: {},
    recipient_value_score: -20,
    recipient_value_band: 'cancel',
    recipient_value_decision: 'cancel',
    recipient_value_policy_version: 'v1',
    campaign_name: 'Cancelled campaign',
    campaign_category: 'blog_education',
    campaign_template_name: 'blog-education',
    campaign_email_type: 'marketing',
    campaign_preference_key: 'marketing_emails',
    campaign_enabled: true,
    campaign_cooldown_days: 14,
    campaign_priority: 'education',
    campaign_sort_priority: 40,
  },
]);

vi.mock('@shared/config/env', () => ({
  serverEnv: {
    AMPLITUDE_API_KEY: 'test-key',
    BASE_URL: 'http://localhost:3000',
    CRON_SECRET: 'test-secret',
  },
}));

vi.mock('@server/analytics', () => ({ trackServerEvent: vi.fn().mockResolvedValue(true) }));
vi.mock('@server/services/email.service', () => ({ getEmailService: () => ({ send: sendMock }) }));
vi.mock('@server/services/email-content-recommendation.service', () => ({
  getEmailContentRecommendationService: () => ({ recommendForIntent: vi.fn() }),
}));
vi.mock('@server/services/revenue-recovery.service', () => ({
  getRevenueRecoveryService: () => ({ queueEligibleRecoveryEmails: vi.fn() }),
}));
vi.mock('@server/cloudflare/account-database', () => ({
  configuredApplicationDatabase: () => ({
    prepare: () => ({ bind: () => ({}) }),
    batch: async () => [{ results: [] }],
  }),
}));
vi.mock('@server/cloudflare/email-lifecycle-delivery', () => delivery);
vi.mock('@server/cloudflare/lifecycle-holdout', () => ({
  releaseD1LifecycleHoldout: vi.fn().mockResolvedValue(0),
}));
vi.mock('@server/cloudflare/email-preferences', () => ({
  readEmailPreferences: vi.fn().mockResolvedValue({
    marketing_emails: true,
    product_updates: true,
    low_credit_alerts: true,
  }),
}));

describe('EmailLifecycleService recipient-value delivery integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    healthStop.value = false;
    healthSince.length = 0;
    delivery.lifecycleHealthStops.mockImplementation(async (_database: unknown, since: string) => {
      healthSince.push(since);
      return healthStop.value;
    });
    delivery.readDueLifecycleRows.mockImplementation(async () => dueRows);
    delivery.readLifecycleQueueHealth.mockImplementation(async () => queueHealthRows[0]);
    delivery.claimLifecycleDelivery.mockResolvedValue({ status: 'claimed', claimId: 'claim-1' });
    delivery.beginLifecycleDelivery.mockResolvedValue(true);
    delivery.finishLifecycleDelivery.mockResolvedValue(true);
    delivery.cancelExpiredLifecycleRows.mockResolvedValue(0);
    delivery.readLifecycleSuppressionHistory.mockResolvedValue({
      same_campaign: 0,
      pending_campaign: 0,
      all_marketing: 0,
      revenue_recent: 0,
      revenue_total: 0,
      lifecycle_total: 0,
      failures: [],
    });
    sendMock.mockResolvedValue({
      success: true,
      skipped: false,
      provider: 'test',
      messageId: 'message-1',
      attemptedProviders: ['test'],
      unavailableProviders: [],
      fallbackReasons: [],
    });
  });

  it('should send keep_high first and leave keep_medium for a later invocation', async () => {
    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 10 });

    expect(sendMock.mock.calls.map(call => call[0].to)).toEqual(['high@example.com']);
    expect(result.eligible).toBe(2);
    expect(result.sent).toBe(1);
    expect(result.recipientValueBandCounts).toEqual({
      protected: 0,
      high: 1,
      medium: 0,
      experiment: 0,
      cancel: 0,
    });
  });

  it('should exclude unclassified rollout rows from delivery', async () => {
    dueRows.splice(0, dueRows.length, {
      ...dueRows[1],
      recipient_value_band: null,
      recipient_value_decision: null,
    });

    const result = await new EmailLifecycleService().processDueQueue({
      dryRun: true,
      batchSize: 10,
    });

    expect(result.recipientValueBandCounts.medium).toBe(0);
    expect(result.eligible).toBe(0);
    expect(result.queued).toBe(0);
  });

  it('should keep a previously released holdout eligible until it is processed', async () => {
    dueRows.splice(0, dueRows.length, {
      ...dueRows[0],
      id: 'queue-held-release',
      recipient_value_score: 20,
      recipient_value_band: 'experiment',
      recipient_value_decision: 'hold_experiment',
      recipient_value_policy_version: 'v1',
      recipient_value_holdout_released_at: '2026-07-11T00:00:00.000Z',
    });

    const result = await new EmailLifecycleService().processDueQueue({
      dryRun: true,
      batchSize: 10,
    });

    expect(result.eligible).toBe(1);
    expect(result.queued).toBe(1);
    expect(result.recipientValueBandCounts.experiment).toBe(1);
  });

  it('should stop non-dry-run delivery when the existing health thresholds recommend stopping', async () => {
    healthStop.value = true;

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 10 });

    expect(result.stoppedByHealth).toBe(true);
    expect(result.eligible).toBe(0);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('should evaluate a one-day recovery window so a repaired provider can resume', async () => {
    const before = Date.now();

    await new EmailLifecycleService().processDueQueue({ batchSize: 10 });

    const since = Date.parse(healthSince[0]);
    const ageHours = (before - since) / (60 * 60 * 1000);
    expect(ageHours).toBeGreaterThanOrEqual(23.99);
    expect(ageHours).toBeLessThanOrEqual(24.01);
  });

  it('should report eligible separately and flag an overdue queue with no eligibility', async () => {
    const health = await new EmailLifecycleService().getQueueHealth(
      new Date('2026-07-25T12:00:00.000Z')
    );

    expect(health).toEqual({
      pending: 20,
      duePending: 12,
      eligible: 0,
      held: 8,
      unclassified: 0,
      eligibilityStalled: true,
      oldestPendingScheduledFor: '2026-07-10T00:00:00.000Z',
    });
  });
});
