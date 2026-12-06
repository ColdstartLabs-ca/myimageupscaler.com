import { createHmac, timingSafeEqual } from 'crypto';
import {
  configuredApplicationDatabase,
  type IAccountDatabase,
} from '@server/cloudflare/account-database';
import {
  beginLifecycleDelivery,
  cancelExpiredLifecycleRows,
  claimLifecycleDelivery,
  finishLifecycleDelivery,
  enqueueLifecycleDelivery,
  lifecycleHealthStops,
  readDueLifecycleRows,
  readLifecycleQueueHealth,
  readLifecycleSuppressionHistory,
  recordLifecycleClick,
  recordLifecyclePurchase,
  retryLifecycleDelivery,
} from '@server/cloudflare/email-lifecycle-delivery';
import { readEmailPreferences } from '@server/cloudflare/email-preferences';
import { GALLERY_EXPIRY_WARNING_CAMPAIGN_KEY } from '@server/cloudflare/gallery-expiry-warnings';
import { releaseD1LifecycleHoldout } from '@server/cloudflare/lifecycle-holdout';
import {
  readLifecycleEligibility,
  selectLifecycleProfiles,
} from '@server/cloudflare/lifecycle-eligibility';
import { trackServerEvent } from '@server/analytics';
import { serverEnv } from '@shared/config/env';
import { getEmailService } from '@server/services/email.service';
import {
  getEmailContentRecommendationService,
  type LifecycleIntent,
} from '@server/services/email-content-recommendation.service';
import {
  getRevenueRecoveryService,
  type IQueueRecoveryEligibilityResult,
} from '@server/services/revenue-recovery.service';
import {
  classifyD1LifecycleRecipient,
  RECIPIENT_VALUE_POLICY_VERSION,
  type RecipientValueBand,
} from '@server/services/email-recipient-value.service';
import { EmailProviderSendError } from '@server/services/email-providers/base-email-provider-adapter';
import { CREDIT_COSTS } from '@shared/config/credits.config';

export type LifecycleEventType =
  | 'queued'
  | 'sent'
  | 'skipped'
  | 'failed'
  | 'clicked'
  | 'returned'
  | 'purchased_after_email'
  | 'unsubscribed'
  | 'suppressed_frequency_cap'
  | 'suppressed_preference';

type EmailPreferenceKey = 'marketing_emails' | 'product_updates' | 'low_credit_alerts';
type LifecycleQueueStatus = 'pending' | 'sent' | 'failed' | 'skipped' | 'cancelled';
type LifecycleHistoryMode = 'enqueue' | 'send';
export type CampaignPriority = 'transactional' | 'revenue_critical' | 'lifecycle' | 'education';
export const LIFECYCLE_DELIVERED_HISTORY_STATUS = 'sent' as const;

/** The zero-credit alert is the only caller allowed to bypass frequency windows. */
export type LifecycleForceFrequencyOverride = 'zero_credit_alert';

interface ICampaign {
  key: string;
  name: string;
  category: string;
  template_name: string;
  email_type: 'transactional' | 'marketing';
  preference_key: EmailPreferenceKey | null;
  enabled: boolean;
  cooldown_days: number;
  priority: CampaignPriority;
  sort_priority: number;
}

export interface ILifecycleDueQueuePolicyRow {
  id: string;
  scheduled_for: string;
  processing_claim_id?: string | null;
  processing_claimed_at?: string | null;
  recipient_value_score?: number | null;
  recipient_value_decision?:
    | 'protected'
    | 'keep_high'
    | 'keep_medium'
    | 'hold_experiment'
    | 'cancel'
    | null;
  recipient_value_policy_version?: string | null;
  recipient_value_classified_at?: string | null;
  recipient_value_holdout_released_at?: string | null;
  campaign_email_type?: 'transactional' | 'marketing';
  campaign_enabled?: boolean;
  campaign_priority?: CampaignPriority;
  campaign_sort_priority?: number;
}

interface IQueueRow extends ILifecycleDueQueuePolicyRow {
  campaign_key: string;
  user_id: string | null;
  recipient_email: string;
  status: LifecycleQueueStatus;
  reason: string | null;
  template_data: Record<string, unknown>;
  metadata: Record<string, unknown>;
  sent_at: string | null;
  created_at: string;
  subscription_id?: string | null;
  recipient_value_band?: RecipientValueBand | null;
  campaign_name?: string;
  campaign_category?: string;
  campaign_template_name?: string;
  campaign_preference_key?: EmailPreferenceKey | null;
  campaign_cooldown_days?: number;
}

export interface IQueueLifecycleEmailInput {
  campaignKey: string;
  userId: string;
  recipientEmail?: string;
  scheduledFor?: Date;
  templateData?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  subscriptionId?: string;
  recoveryAudience?: string;
  forceFrequency?: LifecycleForceFrequencyOverride;
}

export interface IQueueLifecycleEmailResult {
  queued: boolean;
  skipped: boolean;
  queueId?: string;
  reason?: string;
  suppressionRecorded?: boolean;
}

export interface IProcessLifecycleQueueResult {
  queued: number;
  sent: number;
  skipped: number;
  failed: number;
  eligible: number;
  dryRun: boolean;
  recipientValueBandCounts: Record<RecipientValueBand, number>;
  stoppedByHealth: boolean;
  stoppedByProviderCapacity: boolean;
  stoppedByProvider: boolean;
  rescheduled: number;
  providerClassification?: string;
  attemptedProviders: string[];
  unavailableProviders: string[];
  fallbackReasons: string[];
  unclassifiedDueReturned: number;
  providerIoMs: number;
  expiredCancelled: number;
  holdoutReleased: number;
}

function createRecipientValueBandCounts(): Record<RecipientValueBand, number> {
  return {
    protected: 0,
    high: 0,
    medium: 0,
    experiment: 0,
    cancel: 0,
  };
}

function getLifecycleFailureAnalyticsSignal(classification: string): string {
  if (classification === 'complaint') return 'complaint';
  if (classification === 'invalid_recipient' || classification === 'permanent_rejection') {
    return 'hard_bounce';
  }
  return classification;
}

function getQueueRowRecipientValueBand(row: IQueueRow): RecipientValueBand {
  if (row.recipient_value_band) return row.recipient_value_band;
  if (row.recipient_value_decision === 'protected') return 'protected';
  if (row.recipient_value_decision === 'keep_high') return 'high';
  if (row.recipient_value_decision === 'hold_experiment') return 'experiment';
  if (row.recipient_value_decision === 'cancel') return 'cancel';
  return 'medium';
}

export function hasPermanentEmailFailureSignal(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(item => hasPermanentEmailFailureSignal(item));

  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z]/g, '');
    if (/permanentbounce|hardbounce|complaint|complained/.test(normalizedKey)) {
      if (candidate === true) return true;
      if (Array.isArray(candidate) && candidate.length > 0) return true;
      if (
        typeof candidate === 'string' &&
        candidate.trim() !== '' &&
        !['false', 'none', '0', '[]'].includes(candidate.trim().toLowerCase())
      ) {
        return true;
      }
    }
    if (
      typeof candidate === 'string' &&
      /^(event|status|classification|error|message|reason)$/.test(normalizedKey) &&
      /hard.?bounce|permanent.?bounce|complaint|complained|invalid.?recipient/i.test(candidate)
    ) {
      return true;
    }
    if (candidate && typeof candidate === 'object' && hasPermanentEmailFailureSignal(candidate)) {
      return true;
    }
  }
  return false;
}

const CAMPAIGN_PRIORITY_RANK: Record<CampaignPriority, number> = {
  transactional: 0,
  revenue_critical: 1,
  lifecycle: 2,
  education: 3,
};

const RECIPIENT_VALUE_DECISION_RANK: Record<string, number> = {
  protected: 0,
  keep_high: 1,
  keep_medium: 2,
};

export function isLifecycleDueQueueRowEligible(
  row: ILifecycleDueQueuePolicyRow,
  now: Date = new Date()
): boolean {
  if (row.campaign_enabled !== true || !row.campaign_email_type) return false;
  if (row.processing_claim_id) {
    const claimedAt = row.processing_claimed_at ? Date.parse(row.processing_claimed_at) : NaN;
    if (!Number.isFinite(claimedAt) || claimedAt >= now.getTime() - 10 * 60 * 1000) {
      return false;
    }
  }
  if (row.campaign_email_type === 'transactional') return true;
  if (row.recipient_value_policy_version !== RECIPIENT_VALUE_POLICY_VERSION) return false;
  if (row.recipient_value_decision === 'hold_experiment') {
    const releasedAt = row.recipient_value_holdout_released_at
      ? Date.parse(row.recipient_value_holdout_released_at)
      : NaN;
    return Number.isFinite(releasedAt) && releasedAt <= now.getTime();
  }
  return (
    row.recipient_value_decision !== null &&
    row.recipient_value_decision !== undefined &&
    ['protected', 'keep_high', 'keep_medium'].includes(row.recipient_value_decision)
  );
}

export function compareLifecycleDueQueueRows(
  left: ILifecycleDueQueuePolicyRow,
  right: ILifecycleDueQueuePolicyRow
): number {
  const priorityDelta =
    (left.campaign_priority ? CAMPAIGN_PRIORITY_RANK[left.campaign_priority] : 4) -
    (right.campaign_priority ? CAMPAIGN_PRIORITY_RANK[right.campaign_priority] : 4);
  if (priorityDelta !== 0) return priorityDelta;
  const decisionDelta =
    (RECIPIENT_VALUE_DECISION_RANK[left.recipient_value_decision ?? ''] ?? 3) -
    (RECIPIENT_VALUE_DECISION_RANK[right.recipient_value_decision ?? ''] ?? 3);
  if (decisionDelta !== 0) return decisionDelta;
  const scoreDelta = (right.recipient_value_score ?? -1) - (left.recipient_value_score ?? -1);
  if (scoreDelta !== 0) return scoreDelta;
  const campaignSortDelta =
    (right.campaign_sort_priority ?? -1) - (left.campaign_sort_priority ?? -1);
  if (campaignSortDelta !== 0) return campaignSortDelta;
  const scheduledDelta = Date.parse(left.scheduled_for) - Date.parse(right.scheduled_for);
  if (scheduledDelta !== 0) return scheduledDelta;
  return left.id.localeCompare(right.id);
}

export interface IEmailLifecycleQueueHealth {
  pending: number;
  duePending: number;
  eligible: number;
  held: number;
  unclassified: number;
  eligibilityStalled: boolean;
  oldestPendingScheduledFor: string | null;
}

export interface IQueueDailyEligibilityResult {
  queued: number;
  lifecycleQueued: number;
  suppressionsRecorded: number;
  suppressionsReused: number;
  recovery: IQueueRecoveryEligibilityResult;
}

interface IUserEmailContext {
  id: string;
  email: string;
  userName?: string;
}

type BalanceRevalidationResult =
  | { action: 'send'; templateData: Record<string, unknown> }
  | { action: 'cancel'; reason: string };

export const BALANCE_SENSITIVE_CAMPAIGNS = [
  'zero-credits',
  'low-credits',
  'insufficient-credits-finish-image',
  'unused-credits-14d',
  'winback-credit-holder-21d',
] as const;
type BalanceSensitiveCampaign = (typeof BALANCE_SENSITIVE_CAMPAIGNS)[number];
const BALANCE_SENSITIVE_CAMPAIGN_SET: ReadonlySet<BalanceSensitiveCampaign> = new Set(
  BALANCE_SENSITIVE_CAMPAIGNS
);
const PURCHASE_INVALIDATED_HOLDOUT_CAMPAIGNS = new Set([
  'first-result-followup',
  'low-credits',
  'zero-credits',
  'high-usage-free-user',
  'checkout-abandoned-24h',
]);

const REVENUE_CRITICAL_CAP_HOURS = 72;
const MARKETING_CAP_DAYS = 7;

export function evaluateCampaignFrequencyCap(input: {
  priority: CampaignPriority;
  revenueCriticalLast72Hours: number;
  revenueCriticalLast7Days: number;
  lifecycleEducationLast7Days: number;
  allMarketingLast7Days: number;
}): string | null {
  if (input.priority === 'transactional') return null;
  if (input.allMarketingLast7Days >= 3) return 'suppressed_emergency_ceiling';
  if (input.priority === 'revenue_critical') {
    if (input.revenueCriticalLast72Hours >= 1) return 'suppressed_revenue_72h_cap';
    if (input.revenueCriticalLast7Days >= 2) return 'suppressed_revenue_weekly_cap';
    return null;
  }
  return input.lifecycleEducationLast7Days >= 1 ? 'suppressed_lifecycle_weekly_cap' : null;
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

function appendUtm(
  destination: string,
  campaignKey: string,
  templateKey: string,
  baseUrl = serverEnv.BASE_URL
): string {
  const url = new URL(destination, baseUrl);
  url.searchParams.set('utm_source', 'email');
  url.searchParams.set('utm_medium', 'lifecycle');
  url.searchParams.set('utm_campaign', campaignKey);
  url.searchParams.set('utm_content', templateKey);
  return url.pathname + url.search + url.hash;
}

function normalizeInternalDestination(destination: string): string {
  const url = new URL(destination, serverEnv.BASE_URL);
  const base = new URL(serverEnv.BASE_URL);
  if (url.origin !== base.origin || url.pathname.startsWith('//')) {
    throw new Error('Unsafe lifecycle email redirect');
  }
  return url.pathname + url.search + url.hash;
}

export class EmailLifecycleService {
  private readonly emailService = getEmailService();
  private readonly contentService = getEmailContentRecommendationService();

  async queueLifecycleEmail(input: IQueueLifecycleEmailInput): Promise<IQueueLifecycleEmailResult> {
    const database = configuredApplicationDatabase();
    const campaign = await this.getCampaign(input.campaignKey, database);
    if (!campaign?.enabled) {
      return { queued: false, skipped: true, reason: 'campaign_disabled' };
    }

    const user = await this.getUserEmailContext(input.userId, input.recipientEmail, database);
    if (!user?.email) {
      return { queued: false, skipped: true, reason: 'missing_recipient_email' };
    }

    const suppression = await this.getSuppressionReason(campaign, input.userId, {
      historyMode: 'enqueue',
      forceFrequency: Boolean(input.forceFrequency),
      database,
    });
    const now = new Date();
    const scheduledFor = input.scheduledFor ?? now;
    const classification =
      !suppression && campaign.email_type === 'marketing'
        ? await classifyD1LifecycleRecipient(database, user.id, campaign, scheduledFor, now)
        : null;
    const row = await enqueueLifecycleDelivery(
      database,
      {
        userId: user.id,
        recipient: user.email,
        campaign: campaign.key,
        scheduledFor,
        templateData: { userName: user.userName ?? 'there', ...input.templateData },
        metadata: input.metadata ?? {},
        subscriptionId: input.subscriptionId,
        recoveryAudience: input.recoveryAudience,
        reason: suppression,
        classification,
      },
      now
    );
    if (!row) {
      return {
        queued: false,
        skipped: true,
        reason: input.recoveryAudience ? 'recovery_intent_unavailable' : 'campaign_disabled',
      };
    }
    if (row.status === 'skipped') {
      const reason = row.reason ?? undefined;
      if (row.created) {
        await this.trackLifecycleAnalytics('email_lifecycle_skipped', user.id, campaign, {
          reason,
        });
      }
      return {
        queued: false,
        skipped: true,
        queueId: row.id,
        reason,
        suppressionRecorded: row.created,
      };
    }
    if (row.created)
      await this.trackLifecycleAnalytics('email_lifecycle_queued', user.id, campaign);
    return { queued: true, skipped: false, queueId: row.id };
  }

  async queueLowCreditAlert(params: {
    userId: string;
    creditsRemaining: number;
    requiredCredits?: number;
    returnUrl?: string;
    reason?: 'low' | 'zero' | 'insufficient';
  }): Promise<IQueueLifecycleEmailResult> {
    const reason =
      params.reason ??
      (params.requiredCredits && params.requiredCredits > params.creditsRemaining
        ? 'insufficient'
        : params.creditsRemaining <= 0
          ? 'zero'
          : 'low');

    if (reason === 'low' && params.creditsRemaining > 3) {
      return { queued: false, skipped: true, reason: 'above_low_credit_threshold' };
    }

    const campaignKey =
      reason === 'insufficient'
        ? 'insufficient-credits-finish-image'
        : reason === 'zero'
          ? 'zero-credits'
          : 'low-credits';

    const ctaDestination =
      params.returnUrl && reason === 'insufficient' ? params.returnUrl : '/pricing';
    const ctaUrl = appendUtm(ctaDestination, campaignKey, 'low-credits');

    return this.queueLifecycleEmail({
      campaignKey,
      userId: params.userId,
      scheduledFor: reason === 'insufficient' ? addMinutes(new Date(), 10) : new Date(),
      forceFrequency: reason === 'zero' ? 'zero_credit_alert' : undefined,
      templateData: {
        creditsRemaining: Math.max(params.creditsRemaining, 0),
        requiredCredits: params.requiredCredits,
        returnUrl: params.returnUrl,
        ctaUrl,
        preferenceUrl: '/dashboard/settings',
        variant: reason,
      },
      metadata: {
        credits_remaining: params.creditsRemaining,
        required_credits: params.requiredCredits,
        cta_destination: ctaDestination,
      },
    });
  }

  async queueBlogEducationEmail(params: {
    userId: string;
    intent: LifecycleIntent;
    scheduledFor?: Date;
  }): Promise<IQueueLifecycleEmailResult> {
    const recommendation = await this.contentService.recommendForIntent(params.intent);
    const campaignKey = `blog-education-${params.intent}`;
    const articleUrl = appendUtm(recommendation.url, campaignKey, 'blog-education');
    const productCtaUrl = appendUtm(recommendation.productCtaUrl, campaignKey, 'blog-education');

    return this.queueLifecycleEmail({
      campaignKey,
      userId: params.userId,
      scheduledFor: params.scheduledFor ?? addDays(new Date(), 2),
      templateData: {
        articleTitle: recommendation.title,
        articleDescription: recommendation.description,
        articleUrl,
        productCtaUrl,
        productCtaLabel: recommendation.productCtaLabel,
        preferenceUrl: '/dashboard/settings',
      },
      metadata: {
        blog_slug: recommendation.slug,
        intent: params.intent,
        cta_destination: recommendation.productCtaUrl,
      },
    });
  }

  async queueFirstResultFollowup(userId: string): Promise<IQueueLifecycleEmailResult> {
    if (await this.userHasPurchase(userId)) {
      return { queued: false, skipped: true, reason: 'user_already_purchased' };
    }

    return this.queueLifecycleEmail({
      campaignKey: 'first-result-followup',
      userId,
      scheduledFor: addMinutes(new Date(), 15),
      templateData: {
        headline: 'Want a sharper version of your image?',
        featureList: ['Try HD for cleaner edges', 'Use Ultra for print-ready detail'],
        ctaUrl: appendUtm('/upscale', 'first-result-followup', 'feature-reminder'),
        preferenceUrl: '/dashboard/settings',
      },
      metadata: {
        cta_destination: '/upscale',
      },
    });
  }

  async processDueQueue(options?: {
    dryRun?: boolean;
    scanLimit?: number;
    sendLimit?: number;
    /** @deprecated Use scanLimit. Retained for internal caller compatibility. */
    batchSize?: number;
  }): Promise<IProcessLifecycleQueueResult> {
    const dryRun = options?.dryRun ?? false;
    const scanLimit = Math.min(Math.max(1, options?.scanLimit ?? options?.batchSize ?? 50), 250);
    const sendLimit = Math.min(Math.max(1, options?.sendLimit ?? 1), 1);
    const result: IProcessLifecycleQueueResult = {
      queued: 0,
      sent: 0,
      skipped: 0,
      failed: 0,
      eligible: 0,
      dryRun,
      recipientValueBandCounts: createRecipientValueBandCounts(),
      stoppedByHealth: false,
      stoppedByProviderCapacity: false,
      stoppedByProvider: false,
      rescheduled: 0,
      attemptedProviders: [],
      unavailableProviders: [],
      fallbackReasons: [],
      providerIoMs: 0,
      unclassifiedDueReturned: 0,
      expiredCancelled: 0,
      holdoutReleased: 0,
    };

    const database = configuredApplicationDatabase();
    if (!dryRun) {
      if (await lifecycleHealthStops(database, daysAgo(1))) {
        result.stoppedByHealth = true;
        return result;
      }
      const now = new Date();
      result.expiredCancelled = await cancelExpiredLifecycleRows(database, now);
      result.holdoutReleased = await releaseD1LifecycleHoldout(database, now);
    }

    const rawRows = await readDueLifecycleRows<IQueueRow>(database, new Date(), scanLimit);
    result.unclassifiedDueReturned = rawRows.filter(
      row => row.campaign_email_type === 'marketing' && !row.recipient_value_decision
    ).length;
    const rows = rawRows
      .filter(row => Boolean(row) && isLifecycleDueQueueRowEligible(row))
      .sort(compareLifecycleDueQueueRows);
    result.eligible = rows.length;
    let providerSubmissions = 0;

    for (const row of rows) {
      let claimId: string | null = null;
      let submissionStarted = false;
      const mark = async (
        status: 'sent' | 'failed' | 'cancelled' | 'skipped',
        reason?: string,
        receipt?: Record<string, unknown>
      ): Promise<boolean> => {
        return finishLifecycleDelivery(
          database,
          row.id,
          claimId,
          status,
          new Date(),
          reason,
          receipt
        );
      };
      const reschedule = async (reason: string, category: string): Promise<boolean> => {
        if (!claimId) return false;
        return retryLifecycleDelivery(
          database,
          row.id,
          claimId,
          `${category}:${reason}`,
          new Date()
        );
      };
      result.recipientValueBandCounts[getQueueRowRecipientValueBand(row)]++;
      const campaign = this.getCampaignFromQueueRow(row);
      if (!campaign) {
        if (!dryRun) await mark('skipped', 'campaign_missing');
        result.skipped++;
        continue;
      }

      let suppression: string | null = null;
      try {
        suppression = row.user_id
          ? await this.getSuppressionReason(campaign, row.user_id, {
              historyMode: 'send',
              queueId: row.id,
              database,
            })
          : null;
      } catch (error) {
        // Leave the row pending so a transient preference/status read failure
        // is retried by the next cron pass.
        console.error('[EMAIL_LIFECYCLE_SUPPRESSION_CHECK_FAILED]', error);
        result.failed++;
        continue;
      }

      if (suppression) {
        if (!dryRun) {
          if (!(await mark('skipped', suppression))) continue;
          await this.recordLifecycleEvent(
            {
              queueId: row.id,
              userId: row.user_id,
              campaignKey: row.campaign_key,
              eventType:
                suppression === 'suppressed_preference'
                  ? 'suppressed_preference'
                  : 'suppressed_frequency_cap',
              metadata: { reason: suppression },
            },
            database
          );
          await this.trackLifecycleAnalytics('email_lifecycle_skipped', row.user_id, campaign, {
            reason: suppression,
          });
        }
        result.skipped++;
        continue;
      }

      if (dryRun) {
        result.queued++;
        continue;
      }

      try {
        const claim = await claimLifecycleDelivery(database, row.id, new Date());
        if (claim.status === 'claimed') claimId = claim.claimId;
        if (claim.status === 'capacity_exhausted') {
          result.stoppedByProviderCapacity = true;
          break;
        }
        if (claim.status !== 'claimed') continue;
      } catch (error) {
        console.error('[EMAIL_LIFECYCLE_QUEUE_CLAIM_FAILED]', error);
        result.failed++;
        continue;
      }

      let providerStartedAt: number | null = null;
      try {
        let revalidation: BalanceRevalidationResult;
        try {
          revalidation = await this.revalidateBalanceSensitiveCampaign(row);
        } catch (error) {
          console.error('[EMAIL_LIFECYCLE_BALANCE_REVALIDATION_FAILED]', error);
          if (await reschedule('balance_lookup_failed', 'balance_revalidation_failed'))
            result.rescheduled++;
          continue;
        }
        if (revalidation.action === 'cancel') {
          await mark('cancelled', revalidation.reason);
          result.skipped++;
          continue;
        }

        const templateData = await this.prepareTemplateData(
          { ...row, template_data: revalidation.templateData },
          campaign
        );
        if (
          !claimId ||
          !(await beginLifecycleDelivery(
            database,
            row.id,
            claimId,
            new Date(),
            campaign.key === GALLERY_EXPIRY_WARNING_CAMPAIGN_KEY
          ))
        ) {
          continue;
        }
        submissionStarted = true;
        providerStartedAt = Date.now();
        providerSubmissions++;
        const sendResult = await this.emailService.send({
          to: row.recipient_email,
          template: campaign.template_name,
          type: campaign.email_type,
          userId: row.user_id ?? undefined,
          data: templateData,
          singleProviderAttempt: true,
        });
        result.providerIoMs += Date.now() - providerStartedAt;
        providerStartedAt = null;

        if (sendResult.skipped) {
          await mark('skipped', 'provider_preference_skip');
          result.skipped++;
        } else {
          if (!sendResult.success || !sendResult.messageId)
            throw new Error('Email provider returned no delivery receipt');
          const receipt = {
            provider: sendResult.provider,
            messageId: sendResult.messageId,
            attemptedProviders: sendResult.attemptedProviders,
            unavailableProviders: sendResult.unavailableProviders,
            fallbackReasons: sendResult.fallbackReasons,
          };
          if (!(await mark('sent', undefined, receipt))) throw new Error('Delivery claim changed');
          await this.trackLifecycleAnalytics('email_lifecycle_sent', row.user_id, campaign, {
            cta_destination: row.metadata?.cta_destination,
            blog_slug: row.metadata?.blog_slug,
          });
          result.sent++;
        }
        if (providerSubmissions >= sendLimit) break;
      } catch (error) {
        if (providerStartedAt !== null) {
          result.providerIoMs += Date.now() - providerStartedAt;
        }
        const message = error instanceof Error ? error.message : 'Unknown email send failure';
        const providerError = error instanceof EmailProviderSendError ? error : null;
        const isProviderStop =
          providerError?.scope === 'provider' &&
          (providerError.transient || providerError.classification === 'provider_blocked');
        const isCapacityStop =
          providerError?.classification === 'rate_limited' ||
          (providerError?.classification === 'provider_unavailable' &&
            providerError.attemptedProviders.length === 0);
        if (isProviderStop) {
          const category = isCapacityStop
            ? 'provider_capacity_exhausted'
            : `provider_incident_${providerError.classification}`;
          if (providerError.attemptedProviders.length === 0) {
            if (await reschedule(providerError.classification, category)) result.rescheduled++;
          } else {
            result.failed++;
          }
          result.stoppedByProvider = true;
          result.stoppedByProviderCapacity = isCapacityStop;
          result.providerClassification = providerError.classification;
          result.attemptedProviders = [...providerError.attemptedProviders];
          result.unavailableProviders = [...providerError.unavailableProviders];
          result.fallbackReasons = providerError.fallbackReasons.length
            ? [...providerError.fallbackReasons]
            : [providerError.classification];
        } else if (!submissionStarted || providerError?.scope === 'recipient') {
          await mark('failed', providerError?.classification ?? message);
        }
        await this.recordLifecycleEvent(
          {
            queueId: row.id,
            userId: row.user_id,
            campaignKey: row.campaign_key,
            eventType: 'failed',
            metadata: {
              classification: providerError?.classification ?? 'application_error',
              error: getLifecycleFailureAnalyticsSignal(
                providerError?.classification ?? 'application_error'
              ),
              scope: providerError?.scope ?? 'recipient',
              transient: providerError?.transient ?? false,
              attemptedProviders: providerError?.attemptedProviders ?? [],
              unavailableProviders: providerError?.unavailableProviders ?? [],
              fallbackReasons: providerError?.fallbackReasons ?? [],
            },
          },
          database
        );
        await this.trackLifecycleAnalytics('email_lifecycle_skipped', row.user_id, campaign, {
          reason: 'failed',
          classification: providerError?.classification ?? 'application_error',
          scope: providerError?.scope ?? 'recipient',
        });
        if (!isProviderStop) result.failed++;
        if (providerSubmissions >= sendLimit) break;
      }
    }

    return result;
  }

  async getQueueHealth(now: Date = new Date()): Promise<IEmailLifecycleQueueHealth> {
    const row = await readLifecycleQueueHealth(configuredApplicationDatabase(), now);
    const overdue = Number(row.overdue_count ?? 0);
    const eligible = Number(row.eligible_count ?? 0);

    return {
      pending: Number(row.pending_count ?? 0),
      duePending: overdue,
      eligible,
      held: Number(row.held_count ?? 0),
      unclassified: Number(row.unclassified_count ?? 0),
      eligibilityStalled: overdue > 0 && eligible === 0,
      oldestPendingScheduledFor: row.oldest_pending_scheduled_for
        ? String(row.oldest_pending_scheduled_for)
        : null,
    };
  }

  async queueDailyEligibility(options?: { dryRun?: boolean; limit?: number }): Promise<number> {
    const result = await this.queueDailyEligibilityDetailed(options);
    return result.queued;
  }

  async queueDailyEligibilityDetailed(options?: {
    dryRun?: boolean;
    limit?: number;
  }): Promise<IQueueDailyEligibilityResult> {
    const limit = options?.limit ?? 100;
    const dryRun = options?.dryRun ?? false;

    let lifecycleQueued = 0;
    let suppressionsRecorded = 0;
    let suppressionsReused = 0;
    const database = configuredApplicationDatabase();
    const profiles = await selectLifecycleProfiles(database, limit, new Date());
    const userIds = profiles.map(profile => String(profile.id));
    const signalsByUser = await readLifecycleEligibility(database, userIds);

    for (const profile of profiles) {
      const userId = String(profile.id);
      const signals = signalsByUser.get(userId);
      if (!signals) continue;
      const email = signals.email;
      if (!email) continue;

      const createdAt = new Date(String(profile.created_at));
      const uploaded = signals.hasCompletedJob;
      const purchased = signals.hasPurchase;
      const cancelingSubscription = signals.cancelingSubscription;
      const cancelingPeriodEnd = cancelingSubscription?.periodEnd ?? null;
      const lastJob = signals.lastJob;
      const lastJobAt = lastJob?.completedAt ?? null;
      const totalCredits =
        Number(profile.subscription_credits_balance ?? 0) +
        Number(profile.purchased_credits_balance ?? 0);
      const purchasedCredits = Number(profile.purchased_credits_balance ?? 0);

      const candidates: IQueueLifecycleEmailInput[] = [];
      const now = Date.now();
      const ageHours = (now - createdAt.getTime()) / (60 * 60 * 1000);
      const inactiveDays = lastJobAt
        ? (now - lastJobAt.getTime()) / (24 * 60 * 60 * 1000)
        : ageHours / 24;

      if (!uploaded && ageHours >= 2 && ageHours < 24) {
        candidates.push({
          campaignKey: 'signup-no-upload-2h',
          userId,
          recipientEmail: email,
          templateData: {
            ctaUrl: appendUtm('/upscale', 'signup-no-upload-2h', 'lifecycle-welcome'),
            preferenceUrl: '/dashboard/settings',
          },
          metadata: { cta_destination: '/upscale', days_since_last_session: inactiveDays },
        });
      }

      if (!uploaded && ageHours >= 24 && ageHours < 72) {
        candidates.push({
          campaignKey: 'signup-no-upload-24h',
          userId,
          recipientEmail: email,
          templateData: {
            headline: 'Try one of these image workflows',
            featureList: [
              'Restore a portrait',
              'Sharpen a product photo',
              'Prepare an image for print',
            ],
            ctaUrl: appendUtm('/upscale?sample=photo', 'signup-no-upload-24h', 'feature-reminder'),
            preferenceUrl: '/dashboard/settings',
          },
          metadata: {
            cta_destination: '/upscale?sample=photo',
            days_since_last_session: inactiveDays,
          },
        });
      }

      if (!uploaded && ageHours >= 72 && ageHours < 24 * 14) {
        const recommendation = await this.contentService.recommendForIntent('file-prep');
        candidates.push({
          campaignKey: 'signup-no-upload-3d-blog',
          userId,
          recipientEmail: email,
          templateData: {
            articleTitle: recommendation.title,
            articleDescription: recommendation.description,
            articleUrl: appendUtm(recommendation.url, 'signup-no-upload-3d-blog', 'blog-education'),
            productCtaUrl: appendUtm('/upscale', 'signup-no-upload-3d-blog', 'blog-education'),
            productCtaLabel: 'Try it on an image',
            preferenceUrl: '/dashboard/settings',
          },
          metadata: {
            blog_slug: recommendation.slug,
            intent: 'file-prep',
            cta_destination: '/upscale',
            days_since_last_session: inactiveDays,
          },
        });
      }

      if (!uploaded && ageHours >= 24 * 14) {
        candidates.push({
          campaignKey: 'winback-never-uploaded-14d',
          userId,
          recipientEmail: email,
          templateData: {
            ctaUrl: appendUtm('/upscale?sample=photo', 'winback-never-uploaded-14d', 'win-back'),
            preferenceUrl: '/dashboard/settings',
            reason: 'Start with a sample image',
          },
          metadata: {
            cta_destination: '/upscale?sample=photo',
            days_since_last_session: inactiveDays,
          },
        });
      }

      if (uploaded && !purchased && inactiveDays >= 7) {
        candidates.push({
          campaignKey: 'winback-free-7d',
          userId,
          recipientEmail: email,
          templateData: {
            ctaUrl: appendUtm('/upscale', 'winback-free-7d', 'win-back'),
            preferenceUrl: '/dashboard/settings',
            reason: 'Your next image can look better',
          },
          metadata: { cta_destination: '/upscale', days_since_last_session: inactiveDays },
        });
      }

      if (purchasedCredits > 0 && inactiveDays >= 14) {
        candidates.push({
          campaignKey: 'unused-credits-14d',
          userId,
          recipientEmail: email,
          templateData: {
            creditsRemaining: purchasedCredits,
            ctaUrl: appendUtm('/upscale', 'unused-credits-14d', 'unused-credits'),
            preferenceUrl: '/dashboard/settings',
          },
          metadata: {
            credits_remaining: purchasedCredits,
            cta_destination: '/upscale',
            days_since_last_session: inactiveDays,
          },
        });
      }

      if (totalCredits > 0 && inactiveDays >= 21) {
        candidates.push({
          campaignKey: 'winback-credit-holder-21d',
          userId,
          recipientEmail: email,
          templateData: {
            creditsRemaining: totalCredits,
            ctaUrl: appendUtm('/upscale', 'winback-credit-holder-21d', 'unused-credits'),
            preferenceUrl: '/dashboard/settings',
          },
          metadata: {
            credits_remaining: totalCredits,
            cta_destination: '/upscale',
            days_since_last_session: inactiveDays,
          },
        });
      }

      if (purchased && inactiveDays >= 45) {
        candidates.push({
          campaignKey: 'winback-former-buyer-45d',
          userId,
          recipientEmail: email,
          templateData: {
            ctaUrl: appendUtm('/upscale', 'winback-former-buyer-45d', 'win-back'),
            preferenceUrl: '/dashboard/settings',
            reason: 'Try a new image workflow',
          },
          metadata: { cta_destination: '/upscale', days_since_last_session: inactiveDays },
        });
      }

      if (String(profile.subscription_status || '') === 'active' && inactiveDays >= 5) {
        candidates.push({
          campaignKey: 'subscription-idle-5d',
          userId,
          recipientEmail: email,
          templateData: {
            headline: 'Your plan includes features you have not tried yet',
            featureList: ['Batch processing', 'Ultra upscaling', 'Text preservation'],
            ctaUrl: appendUtm('/upscale', 'subscription-idle-5d', 'feature-reminder'),
            preferenceUrl: '/dashboard/settings',
          },
          metadata: { cta_destination: '/upscale', days_since_last_session: inactiveDays },
        });
      }

      if (
        cancelingPeriodEnd &&
        cancelingPeriodEnd.getTime() > now &&
        cancelingPeriodEnd.getTime() - now <= 7 * 24 * 60 * 60 * 1000
      ) {
        candidates.push({
          campaignKey: 'cancelled-period-ending',
          userId,
          recipientEmail: email,
          subscriptionId: cancelingSubscription?.id,
          templateData: {
            ctaUrl: appendUtm('/pricing', 'cancelled-period-ending', 'win-back'),
            preferenceUrl: '/dashboard/settings',
            reason: 'Keep access to premium models',
          },
          metadata: {
            cta_destination: '/pricing',
            period_end: cancelingPeriodEnd.toISOString(),
            days_since_last_session: inactiveDays,
          },
        });
      }

      const blogIntent = this.getIntentFromProcessingMode(lastJob?.processingMode);
      if (blogIntent && lastJobAt && inactiveDays >= 2) {
        const recommendation = await this.contentService.recommendForIntent(blogIntent);
        const campaignKey = `blog-education-${blogIntent}`;
        candidates.push({
          campaignKey,
          userId,
          recipientEmail: email,
          templateData: {
            articleTitle: recommendation.title,
            articleDescription: recommendation.description,
            articleUrl: appendUtm(recommendation.url, campaignKey, 'blog-education'),
            productCtaUrl: appendUtm(recommendation.productCtaUrl, campaignKey, 'blog-education'),
            productCtaLabel: recommendation.productCtaLabel,
            preferenceUrl: '/dashboard/settings',
          },
          metadata: {
            blog_slug: recommendation.slug,
            intent: blogIntent,
            cta_destination: recommendation.productCtaUrl,
            days_since_last_session: inactiveDays,
          },
        });
      }

      for (const candidate of candidates) {
        if (dryRun) {
          lifecycleQueued++;
          continue;
        }
        const outcome = await this.queueLifecycleEmail(candidate);
        if (outcome.queued) lifecycleQueued++;
        if (outcome.suppressionRecorded === true) suppressionsRecorded++;
        if (outcome.suppressionRecorded === false) suppressionsReused++;
      }
    }

    const recoveryResult = await getRevenueRecoveryService().queueEligibleRecoveryEmails({
      dryRun,
      limit,
    });

    return {
      queued: lifecycleQueued + recoveryResult.queued,
      lifecycleQueued,
      suppressionsRecorded: suppressionsRecorded + recoveryResult.suppressionsRecorded,
      suppressionsReused: suppressionsReused + recoveryResult.suppressionsReused,
      recovery: recoveryResult,
    };
  }

  async cancelPendingForUser(
    userId: string,
    reason: string,
    campaignKeys?: string[]
  ): Promise<number> {
    const database = configuredApplicationDatabase();
    const [cancelled] = await database.batch([
      database
        .prepare(
          `UPDATE email_lifecycle_queue SET status = 'cancelled', reason = ?1, updated_at = ?2,
             processing_claim_id = NULL, processing_claimed_at = NULL
           WHERE user_id = ?3 AND status = 'pending' AND delivery_started_at IS NULL
             AND (?4 IS NULL OR campaign_key IN (SELECT value FROM json_each(?4))) RETURNING id`
        )
        .bind(
          reason,
          new Date().toISOString(),
          userId,
          campaignKeys?.length ? JSON.stringify(campaignKeys) : null
        ),
    ]);
    return cancelled.results.length;
  }

  async recordClick(params: {
    queueId: string;
    destination: string;
  }): Promise<{ redirectUrl: string }> {
    const safeDestination = normalizeInternalDestination(params.destination);
    const database = configuredApplicationDatabase();
    const click = await recordLifecycleClick(database, params.queueId, safeDestination, new Date());
    if (!click) throw new Error('Lifecycle email queue row not found');

    const analytics = {
      cta_destination: safeDestination,
      blog_slug: click.blogSlug ?? undefined,
    };
    await this.trackLifecycleAnalytics('email_lifecycle_clicked', click.userId, click, analytics);
    await this.trackLifecycleAnalytics('email_lifecycle_returned', click.userId, click, analytics);
    return { redirectUrl: appendUtm(safeDestination, click.key, click.template_name) };
  }

  createClickToken(queueId: string, destination: string): string {
    const payload = `${queueId}|${destination}`;
    return createHmac('sha256', serverEnv.CRON_SECRET || serverEnv.BASE_URL)
      .update(payload)
      .digest('hex');
  }

  verifyClickToken(queueId: string, destination: string, token: string): boolean {
    const expected = this.createClickToken(queueId, destination);
    const expectedBuffer = Buffer.from(expected);
    const actualBuffer = Buffer.from(token);
    return (
      expectedBuffer.length === actualBuffer.length && timingSafeEqual(expectedBuffer, actualBuffer)
    );
  }

  async recordLifecycleEvent(
    params: {
      queueId?: string | null;
      userId?: string | null;
      eventType: LifecycleEventType;
      campaignKey?: string | null;
      metadata?: Record<string, unknown>;
    },
    database: IAccountDatabase = configuredApplicationDatabase()
  ): Promise<void> {
    await database.batch([
      database
        .prepare(
          `INSERT INTO email_lifecycle_events
             (id, queue_id, user_id, event_type, campaign_key, metadata, occurred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          crypto.randomUUID(),
          params.queueId ?? null,
          params.userId ?? null,
          params.eventType,
          params.campaignKey ?? null,
          JSON.stringify(params.metadata ?? {}),
          new Date().toISOString()
        ),
    ]);
  }

  async recordPurchaseAttribution(
    userId: string,
    metadata: Record<string, unknown> & { sessionId: string }
  ): Promise<void> {
    const database = configuredApplicationDatabase();
    const campaignKey = await recordLifecyclePurchase(database, userId, metadata, new Date());
    if (campaignKey) {
      await trackServerEvent(
        'email_lifecycle_purchase_attributed',
        { campaign_key: campaignKey, ...metadata },
        { apiKey: serverEnv.AMPLITUDE_API_KEY, userId }
      );
    }
  }

  private async prepareTemplateData(
    row: IQueueRow,
    campaign: ICampaign
  ): Promise<Record<string, unknown>> {
    const data = { ...(row.template_data || {}) };
    const withClick = (url: unknown): unknown => {
      if (typeof url !== 'string') return url;
      const destination = normalizeInternalDestination(url);
      const token = this.createClickToken(row.id, destination);
      const clickUrl = new URL('/api/email/click', serverEnv.BASE_URL);
      clickUrl.searchParams.set('q', row.id);
      clickUrl.searchParams.set('url', destination);
      clickUrl.searchParams.set('token', token);
      return clickUrl.toString();
    };

    return {
      ...data,
      campaignKey: campaign.key,
      templateKey: campaign.template_name,
      ctaUrl: withClick(data.ctaUrl),
      articleUrl: withClick(data.articleUrl),
      productCtaUrl: withClick(data.productCtaUrl),
      preferenceUrl: withClick(data.preferenceUrl ?? '/dashboard/settings'),
    };
  }

  private async revalidateBalanceSensitiveCampaign(
    row: IQueueRow
  ): Promise<BalanceRevalidationResult> {
    const templateData = { ...(row.template_data || {}) };
    if (
      row.recipient_value_holdout_released_at &&
      row.user_id &&
      PURCHASE_INVALIDATED_HOLDOUT_CAMPAIGNS.has(row.campaign_key) &&
      (await this.userPurchasedAfterClassification(row))
    ) {
      return { action: 'cancel', reason: 'holdout_recipient_purchased' };
    }
    if (!BALANCE_SENSITIVE_CAMPAIGN_SET.has(row.campaign_key as BalanceSensitiveCampaign)) {
      return { action: 'send', templateData };
    }
    if (!row.user_id) {
      throw new Error('Balance-sensitive lifecycle row is missing a user ID');
    }

    const database = configuredApplicationDatabase();
    const data = (
      await database.batch([
        database
          .prepare(
            `SELECT subscription AS subscription_credits_balance, purchased AS purchased_credits_balance
               FROM credit_balance_projection WHERE user_id = ?`
          )
          .bind(row.user_id),
      ])
    )[0].results[0] as
      | {
          subscription_credits_balance: number;
          purchased_credits_balance: number;
        }
      | undefined;
    if (!data) {
      throw new Error('Failed to load current credit balance: profile missing');
    }

    const subscriptionCredits = Number(data.subscription_credits_balance ?? 0);
    const purchasedCredits = Number(data.purchased_credits_balance ?? 0);
    const totalCredits = subscriptionCredits + purchasedCredits;

    if (row.campaign_key === 'zero-credits') {
      return totalCredits > 0
        ? { action: 'cancel', reason: 'stale_balance_not_zero' }
        : { action: 'send', templateData: { ...templateData, creditsRemaining: 0 } };
    }
    if (row.campaign_key === 'low-credits') {
      return totalCredits >= CREDIT_COSTS.LOW_CREDIT_WARNING_THRESHOLD
        ? { action: 'cancel', reason: 'stale_balance_above_low_credit_threshold' }
        : { action: 'send', templateData: { ...templateData, creditsRemaining: totalCredits } };
    }
    if (row.campaign_key === 'insufficient-credits-finish-image') {
      const requiredCredits = Number(templateData.requiredCredits);
      if (!Number.isFinite(requiredCredits)) {
        throw new Error('Insufficient-credit lifecycle row is missing requiredCredits');
      }
      return totalCredits >= requiredCredits
        ? { action: 'cancel', reason: 'stale_balance_now_sufficient' }
        : { action: 'send', templateData: { ...templateData, creditsRemaining: totalCredits } };
    }
    if (row.campaign_key === 'unused-credits-14d') {
      return purchasedCredits <= 0
        ? { action: 'cancel', reason: 'stale_purchased_balance_empty' }
        : {
            action: 'send',
            templateData: { ...templateData, creditsRemaining: purchasedCredits },
          };
    }
    if (row.campaign_key === 'winback-credit-holder-21d') {
      return totalCredits <= 0
        ? { action: 'cancel', reason: 'stale_total_balance_empty' }
        : { action: 'send', templateData: { ...templateData, creditsRemaining: totalCredits } };
    }
    throw new Error(`Unhandled balance-sensitive campaign: ${row.campaign_key}`);
  }

  private async userPurchasedAfterClassification(row: IQueueRow): Promise<boolean> {
    if (!row.user_id || !row.recipient_value_classified_at) return false;
    const database = configuredApplicationDatabase();
    const [query] = await database.batch([
      database
        .prepare(
          `SELECT id FROM credit_transactions WHERE user_id = ?
         AND type IN ('purchase', 'subscription') AND julianday(created_at) >= julianday(?) LIMIT 1`
        )
        .bind(row.user_id, row.recipient_value_classified_at),
    ]);
    return query.results.length > 0;
  }

  private async getCampaign(
    campaignKey: string,
    database: IAccountDatabase = configuredApplicationDatabase()
  ): Promise<ICampaign | null> {
    const [campaigns] = await database.batch([
      database
        .prepare(
          `SELECT key, name, category, template_name, email_type, preference_key, enabled,
                          cooldown_days, priority, sort_priority
                          FROM email_lifecycle_campaigns WHERE key = ?`
        )
        .bind(campaignKey),
    ]);
    const campaign = campaigns.results[0] as
      | (Omit<ICampaign, 'enabled'> & { enabled: number })
      | undefined;
    return campaign ? { ...campaign, enabled: campaign.enabled === 1 } : null;
  }

  private async getSuppressionReason(
    campaign: ICampaign,
    userId: string,
    options: {
      historyMode: LifecycleHistoryMode;
      forceFrequency?: boolean;
      queueId?: string;
      database: IAccountDatabase;
    }
  ): Promise<string | null> {
    if (campaign.email_type === 'transactional') return null;

    if (!campaign.enabled) return 'campaign_disabled';

    const preferences = await readEmailPreferences(options.database, userId);
    if (
      preferences?.marketing_emails === false ||
      (campaign.preference_key && preferences?.[campaign.preference_key] === false)
    ) {
      return 'suppressed_preference';
    }

    const history = await readLifecycleSuppressionHistory(
      options.database,
      userId,
      campaign.key,
      options.queueId,
      {
        cooldown: daysAgo(campaign.cooldown_days),
        sevenDays: daysAgo(MARKETING_CAP_DAYS),
        seventyTwoHours: daysAgo(REVENUE_CRITICAL_CAP_HOURS / 24),
        ninetyDays: daysAgo(90),
      }
    );
    if (history.failures.some(hasPermanentEmailFailureSignal)) return 'suppressed_email_status';
    if (options.historyMode === 'enqueue' && history.pending_campaign) {
      return 'suppressed_campaign_cooldown';
    }
    if (options.forceFrequency) return null;
    if (history.same_campaign > 0) return 'suppressed_campaign_cooldown';
    return evaluateCampaignFrequencyCap({
      priority: campaign.priority,
      revenueCriticalLast72Hours: history.revenue_recent,
      revenueCriticalLast7Days: history.revenue_total,
      lifecycleEducationLast7Days: history.lifecycle_total,
      allMarketingLast7Days: history.all_marketing,
    });
  }

  private getCampaignFromQueueRow(row: IQueueRow): ICampaign | null {
    if (
      !row.campaign_name ||
      !row.campaign_category ||
      !row.campaign_template_name ||
      !row.campaign_email_type ||
      !row.campaign_priority ||
      row.campaign_enabled === undefined ||
      row.campaign_cooldown_days === undefined ||
      row.campaign_sort_priority === undefined
    ) {
      return null;
    }
    return {
      key: row.campaign_key,
      name: row.campaign_name,
      category: row.campaign_category,
      template_name: row.campaign_template_name,
      email_type: row.campaign_email_type,
      preference_key: row.campaign_preference_key ?? null,
      enabled: row.campaign_enabled,
      cooldown_days: row.campaign_cooldown_days,
      priority: row.campaign_priority,
      sort_priority: row.campaign_sort_priority,
    };
  }

  private async getUserEmailContext(
    userId: string,
    _fallbackEmail?: string,
    database: IAccountDatabase = configuredApplicationDatabase()
  ): Promise<IUserEmailContext | null> {
    const [users] = await database.batch([
      database
        .prepare(
          `SELECT u.id, u.email, u.name AS userName FROM "user" u JOIN profiles p ON p.id = u.id
                    WHERE u.id = ? AND u.emailVerified = 1 AND length(u.email) > 0`
        )
        .bind(userId),
    ]);
    return (users.results[0] as IUserEmailContext | undefined) ?? null;
  }

  private async userHasPurchase(userId: string): Promise<boolean> {
    const database = configuredApplicationDatabase();
    const [purchases] = await database.batch([
      database
        .prepare(
          `SELECT 1 FROM credit_transactions WHERE user_id = ? AND type IN ('purchase', 'subscription') LIMIT 1`
        )
        .bind(userId),
    ]);
    return purchases.results.length > 0;
  }

  private getIntentFromProcessingMode(processingMode?: string): LifecycleIntent | null {
    if (!processingMode) return null;
    if (processingMode === 'portrait') return 'face-restore';
    if (processingMode === 'product') return 'ecommerce';
    if (processingMode === 'enhanced') return 'hd-ultra';
    return null;
  }

  private async trackLifecycleAnalytics(
    eventName:
      | 'email_lifecycle_queued'
      | 'email_lifecycle_sent'
      | 'email_lifecycle_skipped'
      | 'email_lifecycle_clicked'
      | 'email_lifecycle_returned',
    userId: string | null | undefined,
    campaign: Pick<ICampaign, 'key' | 'template_name' | 'category' | 'preference_key'>,
    extra?: Record<string, unknown>
  ): Promise<void> {
    await trackServerEvent(
      eventName,
      {
        campaign_key: campaign.key,
        template_name: campaign.template_name,
        category: campaign.category,
        preference_key: campaign.preference_key,
        ...extra,
      },
      { apiKey: serverEnv.AMPLITUDE_API_KEY, userId: userId ?? undefined }
    );
  }
}

let lifecycleServiceInstance: EmailLifecycleService | null = null;

export function getEmailLifecycleService(): EmailLifecycleService {
  if (!lifecycleServiceInstance) {
    lifecycleServiceInstance = new EmailLifecycleService();
  }
  return lifecycleServiceInstance;
}
