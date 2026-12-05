import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSqliteD1, type ISqliteD1 } from '../../../tests/helpers/d1-sqlite';
import { EmailLifecycleService } from '@server/services/email-lifecycle.service';
import { EmailProviderSendError } from '@server/services/email-providers/base-email-provider-adapter';

const { sendEmailMock, trackServerEventMock, d1 } = vi.hoisted(() => ({
  sendEmailMock: vi.fn(),
  trackServerEventMock: vi.fn().mockResolvedValue(true),
  d1: { current: null as unknown as { database: unknown } },
}));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: { APP_DB: d1.current.database } }),
}));

vi.mock('@shared/config/env', () => ({
  serverEnv: {
    AMPLITUDE_API_KEY: 'test-key',
    BASE_URL: 'http://localhost:3000',
    CRON_SECRET: 'test-secret',
  },
}));

vi.mock('@server/analytics', () => ({
  trackServerEvent: trackServerEventMock,
}));

vi.mock('@server/services/email.service', () => ({
  getEmailService: () => ({
    send: sendEmailMock,
  }),
}));

const NOW = () => new Date().toISOString();
const secondsAgo = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
const daysAgo = (days: number) => secondsAgo(days * 86_400);

interface ICampaignSeed {
  name: string;
  category: string;
  template: string;
  type?: 'marketing' | 'transactional';
  preference?: string | null;
  priority?: string;
  sort: number;
}

const CAMPAIGNS: Record<string, ICampaignSeed> = {
  'low-credits': {
    name: 'Low credits',
    category: 'low_credit',
    template: 'low-credits',
    preference: 'low_credit_alerts',
    priority: 'revenue_critical',
    sort: 90,
  },
  'zero-credits': {
    name: 'Zero credits',
    category: 'low_credit',
    template: 'low-credits',
    preference: 'low_credit_alerts',
    priority: 'revenue_critical',
    sort: 90,
  },
  'insufficient-credits-finish-image': {
    name: 'Insufficient credits',
    category: 'low_credit',
    template: 'low-credits',
    preference: 'low_credit_alerts',
    priority: 'revenue_critical',
    sort: 90,
  },
  'unused-credits-14d': {
    name: 'Unused credits',
    category: 'low_credit',
    template: 'low-credits',
    preference: 'low_credit_alerts',
    priority: 'revenue_critical',
    sort: 90,
  },
  'winback-credit-holder-21d': {
    name: 'Credit-holder winback',
    category: 'low_credit',
    template: 'low-credits',
    preference: 'low_credit_alerts',
    priority: 'revenue_critical',
    sort: 90,
  },
  'first-result-followup': {
    name: 'First result follow-up',
    category: 'lifecycle',
    template: 'first-result-followup',
    preference: 'product_updates',
    priority: 'lifecycle',
    sort: 60,
  },
  'checkout-abandoned-24h': {
    name: 'Checkout Recovery',
    category: 'revenue_recovery',
    template: 'checkout-recovery',
    preference: 'marketing_emails',
    priority: 'revenue_critical',
    sort: 100,
  },
  'credit-wall-dismissed-48h': {
    name: 'Credit wall recovery',
    category: 'revenue_recovery',
    template: 'checkout-recovery',
    preference: 'marketing_emails',
    priority: 'revenue_critical',
    sort: 100,
  },
  'blog-education-face-restore': {
    name: 'Photo restoration guide',
    category: 'blog_education',
    template: 'blog-education',
    preference: 'marketing_emails',
    priority: 'education',
    sort: 40,
  },
  'payment-success': {
    name: 'Payment success',
    category: 'transactional',
    template: 'payment-success',
    type: 'transactional',
    preference: null,
    priority: 'transactional',
    sort: 10,
  },
};

let sqlite: ISqliteD1;

function seedCampaigns() {
  for (const [key, campaign] of Object.entries(CAMPAIGNS)) {
    sqlite.all(
      `INSERT INTO email_lifecycle_campaigns
         (id, key, name, category, template_name, email_type, preference_key, enabled,
          cooldown_days, sort_priority, priority, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 7, ?, ?, ?, ?)`,
      `campaign_${key}`,
      key,
      campaign.name,
      campaign.category,
      campaign.template,
      campaign.type ?? 'marketing',
      campaign.preference ?? null,
      campaign.sort,
      campaign.priority ?? 'lifecycle',
      NOW(),
      NOW()
    );
  }
}

function seedUser(userId: string, email = 'user@example.com') {
  sqlite.all(
    `INSERT INTO profiles (id, role, created_at, updated_at) VALUES (?, 'user', ?, ?)`,
    userId,
    NOW(),
    NOW()
  );
  sqlite.all(
    `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
     VALUES (?, 'Ada', ?, 1, ?, ?)`,
    userId,
    email,
    NOW(),
    NOW()
  );
  setCredits(userId, 0, 0);
}

function setCredits(userId: string, subscription: number, purchased: number) {
  sqlite.all(
    `INSERT OR REPLACE INTO credit_balance_projection (user_id, seq, subscription, purchased)
     VALUES (?, 1, ?, ?)`,
    userId,
    subscription,
    purchased
  );
}

function setPreferences(userId: string, preferences: Record<string, 0 | 1>) {
  const merged = { marketing_emails: 1, product_updates: 1, low_credit_alerts: 1, ...preferences };
  sqlite.all(
    `INSERT OR REPLACE INTO email_preferences
       (user_id, marketing_emails, product_updates, low_credit_alerts, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    userId,
    merged.marketing_emails,
    merged.product_updates,
    merged.low_credit_alerts,
    NOW(),
    NOW()
  );
}

interface IQueueSeed {
  id: string;
  campaign: string;
  userId?: string;
  email?: string;
  status?: string;
  reason?: string | null;
  scheduledFor?: string;
  createdAt?: string;
  sentAt?: string | null;
  templateData?: Record<string, unknown>;
  decision?: string;
  band?: string;
  classifiedAt?: string;
  holdoutReleasedAt?: string | null;
}

function seedQueueRow(row: IQueueSeed) {
  const marketing = (CAMPAIGNS[row.campaign].type ?? 'marketing') === 'marketing';
  sqlite.all(
    `INSERT INTO email_lifecycle_queue
       (id, campaign_key, user_id, recipient_email, scheduled_for, status, reason, template_data,
        metadata, sent_at, created_at, updated_at, recipient_value_score, recipient_value_band,
        recipient_value_decision, recipient_value_reasons, recipient_value_policy_version,
        recipient_value_classified_at, recipient_value_holdout_released_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)`,
    row.id,
    row.campaign,
    row.userId ?? 'user_123',
    row.email ?? 'user@example.com',
    row.scheduledFor ?? secondsAgo(1),
    row.status ?? 'pending',
    row.reason ?? null,
    JSON.stringify(row.templateData ?? {}),
    row.sentAt ?? null,
    row.createdAt ?? NOW(),
    NOW(),
    marketing ? 100 : null,
    marketing ? (row.band ?? 'high') : null,
    marketing ? (row.decision ?? 'keep_high') : null,
    marketing ? 'v1' : null,
    marketing ? (row.classifiedAt ?? NOW()) : null,
    row.holdoutReleasedAt ?? null
  );
}

function seedEmailLog(providerResponse: unknown, status = 'failed', sentAt = NOW()) {
  sqlite.all(
    `INSERT INTO email_logs
       (id, user_id, email_type, template_name, recipient_email, status, provider_response, sent_at)
     VALUES (?, 'user_123', 'marketing', 'low-credits', 'user@example.com', ?, ?, ?)`,
    crypto.randomUUID(),
    status,
    JSON.stringify(providerResponse),
    sentAt
  );
}

function queueRow(id: string) {
  return sqlite.all<{
    id: string;
    campaign_key: string;
    status: string;
    reason: string | null;
    template_data: string;
    delivery_started_at: string | null;
    recipient_value_decision: string | null;
    recipient_value_policy_version: string | null;
    recipient_value_reasons: string;
    scheduled_for: string;
  }>('SELECT * FROM email_lifecycle_queue WHERE id = ?', id)[0];
}

function queueRowsFor(campaign: string, userId = 'user_123') {
  return sqlite.all<{ id: string; status: string; reason: string | null; template_data: string }>(
    'SELECT * FROM email_lifecycle_queue WHERE campaign_key = ? AND user_id = ? ORDER BY created_at, id',
    campaign,
    userId
  );
}

function events(type?: string) {
  return sqlite
    .all<{
      event_type: string;
      campaign_key: string | null;
      queue_id: string | null;
      metadata: string;
    }>(
      type
        ? 'SELECT * FROM email_lifecycle_events WHERE event_type = ?'
        : 'SELECT * FROM email_lifecycle_events',
      ...(type ? [type] : [])
    )
    .map(event => ({ ...event, metadata: JSON.parse(event.metadata) as Record<string, unknown> }));
}

function makeDue(campaign: string, templateData: Record<string, unknown> = {}, id?: string) {
  const queueId = id ?? `queue_${campaign}`;
  seedQueueRow({ id: queueId, campaign, templateData });
  return queueId;
}

describe('EmailLifecycleService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sqlite = createSqliteD1();
    d1.current = sqlite;
    seedCampaigns();
    seedUser('user_123');
    setPreferences('user_123', {});
    sendEmailMock.mockResolvedValue({ success: true, messageId: 'msg_test' });
  });

  afterEach(() => {
    sqlite.close();
  });

  it('suppresses marketing emails for opted-out users', async () => {
    setPreferences('user_123', { low_credit_alerts: 0 });
    const service = new EmailLifecycleService();

    const result = await service.queueLifecycleEmail({
      campaignKey: 'low-credits',
      userId: 'user_123',
      templateData: { creditsRemaining: 3 },
    });

    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('suppressed_preference');
    expect(queueRowsFor('low-credits')[0]).toMatchObject({
      status: 'skipped',
      reason: 'suppressed_preference',
    });
    expect(events()[0]).toMatchObject({
      event_type: 'suppressed_preference',
      campaign_key: 'low-credits',
    });
  });

  it('applies weekly frequency cap', async () => {
    seedQueueRow({
      id: 'sent_1',
      campaign: 'zero-credits',
      status: 'sent',
      sentAt: NOW(),
    });
    const service = new EmailLifecycleService();

    const result = await service.queueLifecycleEmail({
      campaignKey: 'low-credits',
      userId: 'user_123',
      templateData: { creditsRemaining: 3 },
    });

    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('suppressed_revenue_72h_cap');
    expect(queueRowsFor('low-credits')[0]).toMatchObject({
      status: 'skipped',
      reason: 'suppressed_revenue_72h_cap',
    });
  });

  it('should not count another pending campaign as sent history when processing a due row', async () => {
    seedQueueRow({ id: 'pending_other', campaign: 'zero-credits', scheduledFor: daysAgo(-1) });
    makeDue('low-credits', {}, 'queue_due');

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(sendEmailMock).toHaveBeenCalledOnce();
    expect(result.sent).toBe(1);
  });

  it('cancels a stale zero-credit email when the user now has credits', async () => {
    setCredits('user_123', 10, 29);
    const id = makeDue('zero-credits');

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result).toMatchObject({ sent: 0, skipped: 1 });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(queueRow(id)).toMatchObject({ status: 'cancelled', reason: 'stale_balance_not_zero' });
  });

  it('refreshes the low-credit balance immediately before provider submission', async () => {
    setCredits('user_123', 2, 0);
    makeDue('low-credits', { creditsRemaining: 0 });

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result.sent).toBe(1);
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ creditsRemaining: 2 }) })
    );
  });

  it('cancels a low-credit email at the four-credit enqueue boundary', async () => {
    setCredits('user_123', 4, 0);
    const id = makeDue('low-credits', { creditsRemaining: 3 });

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result).toMatchObject({ sent: 0, skipped: 1 });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(queueRow(id)).toMatchObject({
      status: 'cancelled',
      reason: 'stale_balance_above_low_credit_threshold',
    });
  });

  it('cancels an insufficient-credit email when the current balance is sufficient', async () => {
    setCredits('user_123', 10, 0);
    const id = makeDue('insufficient-credits-finish-image', { requiredCredits: 5 });

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result).toMatchObject({ sent: 0, skipped: 1 });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(queueRow(id)).toMatchObject({
      status: 'cancelled',
      reason: 'stale_balance_now_sufficient',
    });
  });

  it('reschedules a balance-sensitive email when the current balance cannot be read', async () => {
    sqlite.all('DELETE FROM credit_balance_projection');
    const id = makeDue('zero-credits');
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result).toMatchObject({ sent: 0, rescheduled: 1 });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(queueRow(id)).toMatchObject({
      status: 'pending',
      reason: 'balance_revalidation_failed:balance_lookup_failed',
    });
    consoleSpy.mockRestore();
  });

  it('sends an eligible zero-credit email with a fresh zero balance', async () => {
    makeDue('zero-credits', { creditsRemaining: 39 });

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result.sent).toBe(1);
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ creditsRemaining: 0 }) })
    );
  });

  it('cancels a low-credit email when the current balance is above the threshold', async () => {
    setCredits('user_123', 5, 0);
    makeDue('low-credits', { creditsRemaining: 2 });

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result.skipped).toBe(1);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('refreshes an insufficient-credit email when the balance remains insufficient', async () => {
    setCredits('user_123', 2, 1);
    makeDue('insufficient-credits-finish-image', { requiredCredits: 5, creditsRemaining: 0 });

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result.sent).toBe(1);
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ creditsRemaining: 3 }) })
    );
  });

  it('uses purchased credits for unused-credit eligibility and rendering', async () => {
    setCredits('user_123', 10, 7);
    makeDue('unused-credits-14d', { creditsRemaining: 50 });

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result.sent).toBe(1);
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ creditsRemaining: 7 }) })
    );
  });

  it('cancels unused-credit and credit-holder winback emails when relevant balances are empty', async () => {
    makeDue('unused-credits-14d', { creditsRemaining: 50 });
    const service = new EmailLifecycleService();
    expect(await service.processDueQueue({ batchSize: 1 })).toMatchObject({ skipped: 1, sent: 0 });

    makeDue('winback-credit-holder-21d', { creditsRemaining: 10 });
    expect(await service.processDueQueue({ batchSize: 1 })).toMatchObject({ skipped: 1, sent: 0 });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('renders the current total for a credit-holder winback email', async () => {
    setCredits('user_123', 10, 4);
    makeDue('winback-credit-holder-21d', { creditsRemaining: 1 });

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result.sent).toBe(1);
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ creditsRemaining: 14 }) })
    );
  });

  it('should report one eligible dry-run candidate for two pending campaigns with no sends', async () => {
    seedQueueRow({ id: 'pending_other', campaign: 'zero-credits' });
    makeDue('low-credits', {}, 'queue_due_dry_run');

    const result = await new EmailLifecycleService().processDueQueue({
      dryRun: true,
      batchSize: 1,
    });

    expect(result).toMatchObject({ eligible: 1, queued: 1, skipped: 0, sent: 0 });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('should report the expected cap in dry-run when a prior sent row exists', async () => {
    seedQueueRow({ id: 'sent_other', campaign: 'zero-credits', status: 'sent', sentAt: NOW() });
    makeDue('low-credits', {}, 'queue_due_after_send');

    const result = await new EmailLifecycleService().processDueQueue({
      dryRun: true,
      batchSize: 1,
    });

    expect(result).toMatchObject({ eligible: 1, queued: 0, skipped: 1, sent: 0 });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('should deduplicate the same pending campaign when enqueueing', async () => {
    seedQueueRow({ id: 'pending_same', campaign: 'low-credits' });

    const result = await new EmailLifecycleService().queueLifecycleEmail({
      campaignKey: 'low-credits',
      userId: 'user_123',
    });

    expect(result).toMatchObject({ skipped: true, reason: 'suppressed_campaign_cooldown' });
    expect(queueRowsFor('low-credits').filter(row => row.status === 'pending')).toEqual([
      expect.objectContaining({ id: 'pending_same' }),
    ]);
  });

  it('should not bypass a complaint when forceFrequency is true', async () => {
    seedEmailLog({ complaint: true });

    const result = await new EmailLifecycleService().queueLifecycleEmail({
      campaignKey: 'zero-credits',
      userId: 'user_123',
      forceFrequency: 'zero_credit_alert',
    });

    expect(result).toMatchObject({ skipped: true, reason: 'suppressed_email_status' });
  });

  it('should reuse a recent identical suppression audit record', async () => {
    setPreferences('user_123', { low_credit_alerts: 0 });
    seedQueueRow({
      id: 'existing_suppression',
      campaign: 'low-credits',
      status: 'skipped',
      reason: 'suppressed_preference',
    });

    const result = await new EmailLifecycleService().queueLifecycleEmail({
      campaignKey: 'low-credits',
      userId: 'user_123',
    });

    expect(result).toMatchObject({
      queueId: 'existing_suppression',
      suppressionRecorded: false,
    });
    expect(queueRowsFor('low-credits')).toHaveLength(1);
    expect(events()).toHaveLength(0);
  });

  it('does not suppress a recipient for a complaint older than 90 days', async () => {
    for (let index = 0; index < 101; index++) {
      seedEmailLog({ error: `transient_${index}` }, 'failed', daysAgo(100 + index));
    }
    seedEmailLog({ complaint: true }, 'failed', daysAgo(400));
    const service = new EmailLifecycleService();

    const result = await service.queueLifecycleEmail({
      campaignKey: 'low-credits',
      userId: 'user_123',
      templateData: { creditsRemaining: 0 },
    });

    expect(result.queued).toBe(true);
    expect(queueRowsFor('low-credits').at(-1)).toMatchObject({ status: 'pending' });
    const stored = queueRow(result.queueId as string);
    expect(stored).toMatchObject({
      recipient_value_decision: expect.any(String),
      recipient_value_policy_version: 'v1',
    });
    expect(JSON.parse(stored.recipient_value_reasons)).toEqual(expect.any(Array));
  });

  it('should leave a transactional enqueue independent of recipient-value classification', async () => {
    const result = await new EmailLifecycleService().queueLifecycleEmail({
      campaignKey: 'payment-success',
      userId: 'user_123',
    });

    expect(result).toMatchObject({ queued: true, skipped: false });
    expect(queueRow(result.queueId as string)).toMatchObject({
      status: 'pending',
      recipient_value_decision: null,
      recipient_value_policy_version: null,
    });
  });

  it('should cancel a released holdout when the recipient purchased after classification', async () => {
    sqlite.all(
      `INSERT INTO credit_transactions (id, user_id, amount, type, created_at)
       VALUES ('purchase-after-hold', 'user_123', 50, 'purchase', ?)`,
      NOW()
    );
    seedQueueRow({
      id: 'queue_holdout',
      campaign: 'low-credits',
      templateData: { creditsRemaining: 0 },
      decision: 'hold_experiment',
      band: 'experiment',
      classifiedAt: '2026-07-20T00:00:00.000Z',
      holdoutReleasedAt: secondsAgo(2),
    });

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result).toMatchObject({ sent: 0, skipped: 1 });
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(queueRow('queue_holdout')).toMatchObject({
      status: 'cancelled',
      reason: 'holdout_recipient_purchased',
    });
  });

  it('should not treat an empty Cloudflare permanent-bounces field as a bounce', async () => {
    seedEmailLog({ provider: 'cloudflare', permanent_bounces: [] });

    const result = await new EmailLifecycleService().queueLifecycleEmail({
      campaignKey: 'low-credits',
      userId: 'user_123',
    });

    expect(result).toMatchObject({ queued: true, skipped: false });
  });

  it('should suppress a recipient when Cloudflare reports a non-empty permanent bounce', async () => {
    seedEmailLog({ provider: 'cloudflare', permanent_bounces: ['redacted'] });

    const result = await new EmailLifecycleService().queueLifecycleEmail({
      campaignKey: 'low-credits',
      userId: 'user_123',
    });

    expect(result).toMatchObject({ skipped: true, reason: 'suppressed_email_status' });
  });

  it('suppresses a recent complaint but only scans a bounded recent window', async () => {
    seedEmailLog({ complaint: true });
    const result = await new EmailLifecycleService().queueLifecycleEmail({
      campaignKey: 'low-credits',
      userId: 'user_123',
      templateData: { creditsRemaining: 0 },
    });
    expect(result).toMatchObject({ skipped: true, reason: 'suppressed_email_status' });
  });

  it('leaves a marketing row pending when the email status lookup fails', async () => {
    sqlite.all('DROP TABLE email_logs');
    const id = makeDue('low-credits', {}, 'queue_status_error');
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result.failed).toBe(1);
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(queueRow(id).status).toBe('pending');
    consoleSpy.mockRestore();
  });

  it('should reschedule once and stop when every provider is rate limited before an attempt', async () => {
    sendEmailMock.mockRejectedValueOnce(
      new EmailProviderSendError(
        'Brevo rate limit reached',
        'rate_limited',
        true,
        [],
        false,
        [],
        ['rate_limited']
      )
    );
    seedUser('user_second', 'second@example.com');
    seedQueueRow({ id: 'queue_first', campaign: 'low-credits' });
    seedQueueRow({
      id: 'queue_second',
      campaign: 'low-credits',
      userId: 'user_second',
      email: 'second@example.com',
    });

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 2 });

    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(result.failed).toBe(0);
    expect(result.rescheduled).toBe(1);
    expect(result.stoppedByProvider).toBe(true);
    expect(result.stoppedByProviderCapacity).toBe(true);
    expect(queueRow('queue_first')).toMatchObject({
      status: 'pending',
      reason: expect.stringContaining('provider_capacity_exhausted'),
    });
    expect(events('failed')).toContainEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({
          classification: 'rate_limited',
          attemptedProviders: [],
          unavailableProviders: [],
          fallbackReasons: ['rate_limited'],
        }),
      })
    );
  });

  it('should stop and leave the delivery in flight when a provider rate limit follows an attempt', async () => {
    sendEmailMock.mockRejectedValueOnce(
      new EmailProviderSendError(
        'Brevo rate limit reached',
        'rate_limited',
        true,
        ['brevo'],
        false,
        [],
        ['rate_limited']
      )
    );
    makeDue('low-credits', {}, 'queue_attempted');

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result).toMatchObject({
      failed: 1,
      rescheduled: 0,
      stoppedByProvider: true,
      stoppedByProviderCapacity: true,
    });
    // A provider attempt may have delivered, so the row is not re-queued for another send.
    expect(queueRow('queue_attempted').delivery_started_at).not.toBeNull();
    expect(events('failed')).toContainEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({
          classification: 'rate_limited',
          attemptedProviders: ['brevo'],
        }),
      })
    );
  });

  it('should stop immediately when Brevo reports an account block', async () => {
    sendEmailMock.mockRejectedValueOnce(
      new EmailProviderSendError('Brevo account is blocked', 'provider_blocked', false, [], false)
    );
    seedUser('user_blocked', 'blocked@example.com');
    seedQueueRow({
      id: 'queue_blocked',
      campaign: 'low-credits',
      userId: 'user_blocked',
      email: 'blocked@example.com',
    });

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result.stoppedByProvider).toBe(true);
    expect(result.stoppedByProviderCapacity).toBe(false);
    expect(result.rescheduled).toBe(1);
    expect(events('failed')).toContainEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({ classification: 'provider_blocked' }),
      })
    );
  });

  it('does not apply bounce suppression to transactional campaigns', async () => {
    seedEmailLog({ permanent_bounce: true });
    const result = await new EmailLifecycleService().queueLifecycleEmail({
      campaignKey: 'payment-success',
      userId: 'user_123',
    });
    expect(result.queued).toBe(true);
  });

  it('queues low credit alert at threshold', async () => {
    const service = new EmailLifecycleService();

    const result = await service.queueLowCreditAlert({
      userId: 'user_123',
      creditsRemaining: 3,
    });

    expect(result.queued).toBe(true);
    const [row] = queueRowsFor('low-credits');
    expect(row).toMatchObject({ status: 'pending' });
    expect(JSON.parse(row.template_data)).toMatchObject({ creditsRemaining: 3, variant: 'low' });
  });

  it('does not queue low credit alert when opted out', async () => {
    setPreferences('user_123', { low_credit_alerts: 0 });
    const service = new EmailLifecycleService();

    const result = await service.queueLowCreditAlert({
      userId: 'user_123',
      creditsRemaining: 3,
    });

    expect(result.skipped).toBe(true);
    expect(events()[0]).toMatchObject({ event_type: 'suppressed_preference' });
  });

  it('queues first result follow-up after activation', async () => {
    const service = new EmailLifecycleService();

    const result = await service.queueFirstResultFollowup('user_123');

    expect(result.queued).toBe(true);
    const [row] = queueRowsFor('first-result-followup');
    expect(row).toMatchObject({ status: 'pending' });
    expect(JSON.parse(row.template_data)).toMatchObject({
      headline: 'Want a sharper version of your image?',
    });
  });

  it('should queue checkout recovery with click tracking', async () => {
    sendEmailMock.mockResolvedValueOnce({
      success: true,
      messageId: 'msg_fallback',
      provider: 'brevo',
      attemptedProviders: ['cloudflare', 'brevo'],
      unavailableProviders: [],
      fallbackReasons: ['provider_unavailable'],
    });
    makeDue(
      'checkout-abandoned-24h',
      {
        ctaUrl: '/pricing?recovery=checkout-abandoned',
        preferenceUrl: '/dashboard/settings',
        recoveryAudience: 'checkout_abandoner',
      },
      'queue_recovery_1'
    );
    const service = new EmailLifecycleService();

    const result = await service.processDueQueue({ batchSize: 1 });

    expect(result.sent).toBe(1);
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        template: 'checkout-recovery',
        data: expect.objectContaining({
          ctaUrl: expect.stringContaining('/api/email/click'),
          recoveryAudience: 'checkout_abandoner',
        }),
      })
    );
    expect(sendEmailMock.mock.calls[0][0].data.ctaUrl).toContain('queue_recovery_1');
    expect(sendEmailMock.mock.calls[0][0].data.ctaUrl).toContain('token=');
    expect(queueRow('queue_recovery_1').status).toBe('sent');
    expect(events('sent')).toContainEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({
          provider: 'brevo',
          attemptedProviders: ['cloudflare', 'brevo'],
          fallbackReasons: ['provider_unavailable'],
        }),
      })
    );
  });

  it('should submit only the highest-priority row per invocation', async () => {
    for (let index = 0; index < 251; index++) {
      seedUser(`user_edu_${index}`, `edu${index}@example.com`);
      seedQueueRow({
        id: `queue_education_${index}`,
        campaign: 'blog-education-face-restore',
        userId: `user_edu_${index}`,
        email: `edu${index}@example.com`,
      });
    }
    seedUser('user_456', 'buyer@example.com');
    seedQueueRow({
      id: 'queue_revenue',
      campaign: 'low-credits',
      userId: 'user_456',
      email: 'buyer@example.com',
    });
    const service = new EmailLifecycleService();

    await service.processDueQueue({ batchSize: 2 });

    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(sendEmailMock.mock.calls[0][0]).toMatchObject({
      to: 'buyer@example.com',
      template: 'low-credits',
    });
  });

  it('should fail only the rejected recipient and not stop future drains', async () => {
    seedUser('user_untouched', 'untouched@example.com');
    seedQueueRow({ id: 'queue_rejected', campaign: 'low-credits' });
    seedQueueRow({
      id: 'queue_untouched',
      campaign: 'low-credits',
      userId: 'user_untouched',
      email: 'untouched@example.com',
    });
    sendEmailMock.mockRejectedValueOnce(
      new EmailProviderSendError('recipient rejected', 'invalid_recipient', false, ['brevo'], false)
    );

    const result = await new EmailLifecycleService().processDueQueue({
      scanLimit: 2,
      sendLimit: 1,
    });

    expect(sendEmailMock).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ failed: 1, sent: 0, stoppedByProvider: false });
    expect(queueRow('queue_rejected').status).toBe('failed');
    expect(queueRow('queue_untouched').status).toBe('pending');
    expect(events('failed')).toContainEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({
          classification: 'invalid_recipient',
          error: 'hard_bounce',
        }),
      })
    );
  });

  it('should keep a permanent provider request failure in flight without leaking raw content', async () => {
    const sensitive = 'person@example.com Subject: Private payload-marker-123';
    makeDue('low-credits', {}, 'queue_provider_request');
    sendEmailMock.mockRejectedValueOnce(
      new EmailProviderSendError(
        sensitive,
        'provider_request',
        false,
        ['brevo'],
        false,
        [],
        ['provider_request']
      )
    );

    const result = await new EmailLifecycleService().processDueQueue({ sendLimit: 1 });
    const recorded = JSON.stringify({
      queue: sqlite.all('SELECT * FROM email_lifecycle_queue'),
      events: events(),
      analytics: trackServerEventMock.mock.calls,
    });

    expect(result).toMatchObject({ rescheduled: 0, stoppedByProvider: false, failed: 1 });
    // The provider may have accepted the message, so the row is neither retried nor marked failed.
    const stored = queueRow('queue_provider_request');
    expect(stored.status).toBe('pending');
    expect(stored.delivery_started_at).not.toBeNull();
    expect(recorded).not.toContain('payload-marker-123');
    expect(recorded).not.toContain('Private');
    expect(events('failed')).toContainEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({
          classification: 'provider_request',
          scope: 'provider',
        }),
      })
    );
  });

  it('should honor marketing opt out for recovery campaigns', async () => {
    setPreferences('user_123', { marketing_emails: 0 });
    const service = new EmailLifecycleService();

    const result = await service.queueLifecycleEmail({
      campaignKey: 'credit-wall-dismissed-48h',
      userId: 'user_123',
      templateData: {
        ctaUrl: '/pricing?recovery=credit-wall',
        preferenceUrl: '/dashboard/settings',
        recoveryAudience: 'credit_wall_dismissed',
      },
    });

    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('suppressed_preference');
    expect(queueRowsFor('credit-wall-dismissed-48h')[0]).toMatchObject({
      status: 'skipped',
      reason: 'suppressed_preference',
    });
    expect(events()[0]).toMatchObject({
      event_type: 'suppressed_preference',
      campaign_key: 'credit-wall-dismissed-48h',
    });
  });

  it('reschedules transient provider failures that occur before any provider attempt', async () => {
    makeDue('low-credits', {}, 'queue_transient');
    sendEmailMock.mockRejectedValueOnce(
      new EmailProviderSendError('provider unavailable', 'provider_error', true, [])
    );

    const result = await new EmailLifecycleService().processDueQueue({ batchSize: 1 });

    expect(result.failed).toBe(0);
    expect(result.rescheduled).toBe(1);
    expect(result.stoppedByProvider).toBe(true);
    expect(queueRow('queue_transient')).toMatchObject({
      status: 'pending',
      reason: expect.stringContaining('provider_incident_provider_error'),
    });
  });
});
