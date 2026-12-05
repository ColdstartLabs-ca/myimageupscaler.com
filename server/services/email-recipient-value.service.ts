import { getPricingRegion, type PricingRegion } from '@shared/config/pricing-regions';
import { type IAccountDatabase } from '@server/cloudflare/account-database';
import { readLifecycleRecipientSignals } from '@server/cloudflare/email-lifecycle-delivery';

export const RECIPIENT_VALUE_POLICY_VERSION = 'v1' as const;
export const UNKNOWN_RECIPIENT_COUNTRY = 'UNKNOWN' as const;

export type RecipientValuePolicyVersion = typeof RECIPIENT_VALUE_POLICY_VERSION;
export type RecipientValueCampaignPriority =
  | 'transactional'
  | 'revenue_critical'
  | 'lifecycle'
  | 'education';
export type RecipientValueDecision =
  | 'protected'
  | 'keep_high'
  | 'keep_medium'
  | 'hold_experiment'
  | 'cancel';
export type RecipientValueBand = 'protected' | 'high' | 'medium' | 'experiment' | 'cancel';
export type RecipientValueRunAction = 'apply' | 'rollback';

export interface IRecipientValueIntentSignal {
  audienceKey: string;
  status?: string | null;
  lastSeenAt: string | Date;
}

export interface IRecipientValueInput {
  emailType: 'transactional' | 'marketing';
  campaignKey: string;
  campaignPriority: RecipientValueCampaignPriority;
  campaignSortPriority?: number;
  priorPackPurchase?: boolean;
  priorSubscriptionTransaction?: boolean;
  subscriptionStatus?: string | null;
  recentIntents?: readonly IRecipientValueIntentSignal[];
  recoveryIntents?: readonly IRecipientValueIntentSignal[];
  creditsConsumed?: number;
  lifetimeCreditsConsumed?: number;
  emailEngagedWithin90Days?: boolean;
  country?: string | null;
  createdAt: string | Date;
  scheduledFor: string | Date;
  now?: string | Date;
  suppressedReason?: string | null;
  concurrentClaim?: boolean;
  campaignMissing?: boolean;
}

export type IRecipientValueSignals = IRecipientValueInput;

export interface IRecipientValueClassification {
  score: number;
  baseScore: number;
  band: RecipientValueBand;
  decision: RecipientValueDecision;
  reasons: string[];
  policyVersion: RecipientValuePolicyVersion;
  normalizedCountry: string;
}

export interface IRecipientValueAuditOptions {
  pageSize?: number;
  onProgress?: (processedCount: number) => void;
}

export interface IRecipientValueSummary {
  candidateCount: number;
  candidateChecksum: string;
  byDecision: Record<string, number>;
  byReason: Record<string, number>;
  byCampaign: Record<string, number>;
  byCountry: Record<string, number>;
  byBand: Record<string, number>;
}

export interface IRecipientValueAuditResult {
  runId: string;
  summary: IRecipientValueSummary;
}

export interface IApplyRecipientValueRunInput {
  action: RecipientValueRunAction;
  runId: string;
  policyVersion: string;
  expectedCount: number;
}

export interface IApplyRecipientValueRunResult {
  runId: string;
  action: RecipientValueRunAction;
  mode: string;
  changedCount: number;
  cancelledCount: number;
  heldCount: number;
  keptCount: number;
}

export interface IClassifyRecipientValueEnqueueInput {
  campaignKey: string;
  userId: string;
  scheduledFor: Date;
}

export interface IEmailRecipientValuePerformanceRow {
  country: string;
  pricing_region: string;
  campaign_key: string;
  policy_version: string;
  value_band: string;
  classified_count: number;
  held_count: number;
  cancelled_count: number;
  sent_count: number;
  clicked_count: number;
  returned_count: number;
  purchased_after_email_count: number;
  send_to_purchase_conversion_rate: number | null;
  conversion_ci_lower: number | null;
  conversion_ci_upper: number | null;
  hard_bounce_count: number;
  complaint_count: number;
  hard_bounce_rate: number | null;
  complaint_rate: number | null;
  revenue_multiplier: number;
  evidence_status: string;
}

interface ICampaignSignal {
  key: string;
  email_type: 'transactional' | 'marketing';
  preference_key: 'marketing_emails' | 'product_updates' | 'low_credit_alerts' | null;
  priority: RecipientValueCampaignPriority;
  sort_priority: number;
}

interface IEmailLogSignal {
  user_id: string | null;
  provider_response: unknown;
  status: string;
}

const CUSTOMER_HISTORY_POINTS = {
  pack: 100,
  subscriptionTransaction: 100,
  activeSubscription: 120,
} as const;

const PURCHASE_INTENT_POINTS = {
  checkout_abandoner: 80,
  upgrade_click_no_purchase: 60,
  credit_wall_dismissed: 55,
} as const;

const DECISION_RANK: Record<RecipientValueDecision, number> = {
  cancel: 0,
  hold_experiment: 1,
  keep_medium: 2,
  keep_high: 3,
  protected: 4,
};

const INTENT_WINDOW_DAYS = 14;

const ISO_UNKNOWN_COUNTRY_CODES = new Set(['', 'XX', 'ZZ', 'UN', UNKNOWN_RECIPIENT_COUNTRY]);

export function normalizeRecipientCountry(country: string | null | undefined): string {
  const normalized = typeof country === 'string' ? country.trim().toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(normalized) || ISO_UNKNOWN_COUNTRY_CODES.has(normalized)) {
    return UNKNOWN_RECIPIENT_COUNTRY;
  }
  return normalized;
}

function asDate(value: string | Date | undefined, fallback: Date): Date {
  const parsed = value instanceof Date ? new Date(value) : value ? new Date(value) : fallback;
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

function addReason(reasons: string[], reason: string): void {
  if (!reasons.includes(reason)) reasons.push(reason);
}

function addScore(
  reasons: string[],
  reason: string,
  points: number,
  state: { score: number }
): void {
  state.score += points;
  addReason(reasons, reason);
}

function getSuppressionReasonCode(reason: string | null | undefined): string | null {
  if (!reason) return null;
  const knownReasons = new Set([
    'suppressed_preference',
    'suppressed_email_status',
    'suppressed_campaign_cooldown',
    'suppressed_frequency_cap',
    'suppressed_emergency_ceiling',
  ]);
  return knownReasons.has(reason) ? reason : 'existing_suppression';
}

function getRecentIntents(input: IRecipientValueInput, now: Date): IRecipientValueIntentSignal[] {
  const intents = [...(input.recentIntents ?? input.recoveryIntents ?? [])];
  const cutoff = now.getTime() - INTENT_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  return intents.filter(intent => {
    if (intent.status && !['active', 'queued'].includes(intent.status)) return false;
    const lastSeen = asDate(intent.lastSeenAt, new Date(0));
    return lastSeen.getTime() >= cutoff && lastSeen.getTime() <= now.getTime();
  });
}

function getDecisionForScore(score: number): RecipientValueDecision {
  if (score >= 80) return 'keep_high';
  if (score >= 40) return 'keep_medium';
  if (score >= 10) return 'hold_experiment';
  return 'cancel';
}

function getBandForDecision(decision: RecipientValueDecision): RecipientValueBand {
  if (decision === 'protected') return 'protected';
  if (decision === 'keep_high') return 'high';
  if (decision === 'keep_medium') return 'medium';
  if (decision === 'hold_experiment') return 'experiment';
  return 'cancel';
}

function raiseDecisionAtLeast(
  current: RecipientValueDecision,
  minimum: 'keep_medium' | 'keep_high'
): RecipientValueDecision {
  return DECISION_RANK[current] >= DECISION_RANK[minimum] ? current : minimum;
}

function getPricingRegionForCountry(country: string): PricingRegion | 'unknown' {
  if (country === UNKNOWN_RECIPIENT_COUNTRY) return 'unknown';
  return getPricingRegion(country).region;
}

export function classifyRecipient(input: IRecipientValueInput): IRecipientValueClassification {
  const now = asDate(input.now, new Date());
  const normalizedCountry = normalizeRecipientCountry(input.country);
  const reasons: string[] = [];

  if (input.emailType === 'transactional') {
    return {
      score: 0,
      baseScore: 0,
      band: 'protected',
      decision: 'protected',
      reasons: ['transactional_protected'],
      policyVersion: RECIPIENT_VALUE_POLICY_VERSION,
      normalizedCountry,
    };
  }

  if (input.campaignMissing) {
    return {
      score: 0,
      baseScore: 0,
      band: 'protected',
      decision: 'protected',
      reasons: ['campaign_missing'],
      policyVersion: RECIPIENT_VALUE_POLICY_VERSION,
      normalizedCountry,
    };
  }

  const suppressionReason = getSuppressionReasonCode(input.suppressedReason);
  if (suppressionReason) {
    return {
      score: 0,
      baseScore: 0,
      band: 'protected',
      decision: 'protected',
      reasons: [suppressionReason],
      policyVersion: RECIPIENT_VALUE_POLICY_VERSION,
      normalizedCountry,
    };
  }

  if (input.concurrentClaim) {
    return {
      score: 0,
      baseScore: 0,
      band: 'protected',
      decision: 'protected',
      reasons: ['concurrent_claim'],
      policyVersion: RECIPIENT_VALUE_POLICY_VERSION,
      normalizedCountry,
    };
  }

  const state = { score: 0 };
  const history = {
    priorPackPurchase: input.priorPackPurchase === true,
    priorSubscriptionTransaction: input.priorSubscriptionTransaction === true,
    activeSubscription: ['active', 'trialing'].includes(input.subscriptionStatus ?? ''),
    formerSubscription: ['canceled', 'past_due', 'unpaid'].includes(input.subscriptionStatus ?? ''),
  };

  if (history.activeSubscription) {
    addScore(reasons, 'active_subscription', CUSTOMER_HISTORY_POINTS.activeSubscription, state);
  } else if (history.priorPackPurchase) {
    addScore(reasons, 'prior_pack_buyer', CUSTOMER_HISTORY_POINTS.pack, state);
  } else if (history.priorSubscriptionTransaction) {
    addScore(
      reasons,
      'prior_subscription_transaction',
      CUSTOMER_HISTORY_POINTS.subscriptionTransaction,
      state
    );
  }

  const recentIntents = getRecentIntents(input, now);
  if (recentIntents.some(intent => intent.audienceKey === 'high_usage_free_user')) {
    addReason(reasons, 'high_usage_intent_14d');
  }
  const selectedIntent = [...recentIntents]
    .filter(intent => intent.audienceKey in PURCHASE_INTENT_POINTS)
    .sort((a, b) => {
      const pointDifference =
        PURCHASE_INTENT_POINTS[b.audienceKey as keyof typeof PURCHASE_INTENT_POINTS] -
        PURCHASE_INTENT_POINTS[a.audienceKey as keyof typeof PURCHASE_INTENT_POINTS];
      return pointDifference || a.audienceKey.localeCompare(b.audienceKey);
    })[0];

  if (selectedIntent) {
    const audienceKey = selectedIntent.audienceKey as keyof typeof PURCHASE_INTENT_POINTS;
    addScore(
      reasons,
      audienceKey === 'checkout_abandoner'
        ? 'checkout_intent_14d'
        : audienceKey === 'upgrade_click_no_purchase'
          ? 'upgrade_intent_14d'
          : 'credit_wall_intent_14d',
      PURCHASE_INTENT_POINTS[audienceKey],
      state
    );
  }

  const creditsConsumed = Math.max(
    0,
    Number(input.creditsConsumed ?? input.lifetimeCreditsConsumed ?? 0)
  );
  if (creditsConsumed >= 10) addScore(reasons, 'usage_10_plus_credits', 40, state);
  else if (creditsConsumed >= 3) addScore(reasons, 'usage_3_to_9_credits', 20, state);

  if (input.emailEngagedWithin90Days) addScore(reasons, 'engaged_90d', 30, state);

  if (input.campaignPriority === 'revenue_critical') {
    addScore(reasons, 'revenue_critical_campaign', 30, state);
  } else if (input.campaignPriority === 'lifecycle') {
    addScore(reasons, 'lifecycle_campaign', 5, state);
  } else if (input.campaignPriority === 'education') {
    addScore(reasons, 'education_campaign', -20, state);
  }

  if (input.campaignKey === 'winback-never-uploaded-14d') {
    addScore(reasons, 'winback_never_uploaded_14d', -30, state);
  }

  if (normalizedCountry === UNKNOWN_RECIPIENT_COUNTRY) {
    addReason(reasons, 'country_unknown');
  } else if (normalizedCountry === 'US') {
    addScore(reasons, 'country_us', 25, state);
  } else if (normalizedCountry === 'GB' || normalizedCountry === 'CA') {
    addScore(reasons, 'country_gb_ca', 20, state);
  } else if (normalizedCountry === 'IN') {
    addScore(reasons, 'country_in', -20, state);
    addReason(reasons, 'discounted_region');
  } else if (normalizedCountry === 'PH') {
    addScore(reasons, 'country_ph', -40, state);
    addReason(reasons, 'discounted_region');
  } else if (getPricingRegionForCountry(normalizedCountry) === 'standard') {
    addScore(reasons, 'standard_price_country', 10, state);
  } else {
    addScore(reasons, 'discounted_region', -10, state);
  }

  const scheduledFor = asDate(input.scheduledFor, now);
  const ageDays = Math.max(0, (now.getTime() - scheduledFor.getTime()) / (24 * 60 * 60 * 1000));
  if (ageDays <= 7) addScore(reasons, 'fresh_0_to_7d', 10, state);
  else if (ageDays <= 30) addReason(reasons, 'fresh_8_to_30d');
  else if (ageDays <= 60) addScore(reasons, 'stale_31_to_60d', -30, state);
  else addScore(reasons, 'stale_over_60d', -50, state);

  const baseScore = state.score;
  let decision = getDecisionForScore(baseScore);
  const hasPurchaseHistory =
    history.priorPackPurchase || history.priorSubscriptionTransaction || history.activeSubscription;
  const hasSubscriberProtection = hasPurchaseHistory || history.formerSubscription;
  const hasCheckoutIntent = selectedIntent?.audienceKey === 'checkout_abandoner';
  const hasStrongPurchaseIntent = Boolean(selectedIntent);

  if (history.priorPackPurchase || history.priorSubscriptionTransaction) {
    decision = raiseDecisionAtLeast(decision, 'keep_high');
    addReason(reasons, 'override_former_buyer');
  }
  if (history.activeSubscription || history.formerSubscription) {
    decision = raiseDecisionAtLeast(decision, 'keep_high');
    addReason(
      reasons,
      history.activeSubscription ? 'override_active_subscriber' : 'override_former_subscriber'
    );
  }
  if (hasCheckoutIntent) {
    decision = raiseDecisionAtLeast(decision, 'keep_high');
    addReason(reasons, 'override_checkout_intent');
  } else if (selectedIntent) {
    decision = raiseDecisionAtLeast(decision, 'keep_medium');
    addReason(reasons, 'override_recent_purchase_intent');
  }

  const staleNeverUploaded = input.campaignKey === 'winback-never-uploaded-14d' && ageDays > 30;
  if (staleNeverUploaded && !hasSubscriberProtection && !hasStrongPurchaseIntent) {
    decision = 'cancel';
    addReason(reasons, 'stale_never_uploaded_over_30d');
  }

  const lifetimeUsageProtectsIndia = creditsConsumed >= 10;
  if (
    normalizedCountry === 'PH' &&
    !hasSubscriberProtection &&
    !hasStrongPurchaseIntent &&
    DECISION_RANK[decision] > DECISION_RANK.hold_experiment
  ) {
    decision = 'hold_experiment';
    addReason(reasons, 'country_ph_hold_cap');
  }
  if (
    normalizedCountry === 'IN' &&
    !hasSubscriberProtection &&
    !hasStrongPurchaseIntent &&
    !lifetimeUsageProtectsIndia &&
    DECISION_RANK[decision] > DECISION_RANK.hold_experiment
  ) {
    decision = 'hold_experiment';
    addReason(reasons, 'country_in_hold_cap');
  }

  return {
    score: state.score,
    baseScore,
    band: getBandForDecision(decision),
    decision,
    reasons,
    policyVersion: RECIPIENT_VALUE_POLICY_VERSION,
    normalizedCountry,
  };
}

function ensurePriority(value: unknown): RecipientValueCampaignPriority {
  if (
    value === 'transactional' ||
    value === 'revenue_critical' ||
    value === 'lifecycle' ||
    value === 'education'
  ) {
    return value;
  }
  return 'lifecycle';
}

function hasDeliverabilityFailure(
  logs: readonly Pick<IEmailLogSignal, 'provider_response'>[]
): boolean {
  return logs.some(log => {
    const response = JSON.stringify(log.provider_response ?? {}).toLowerCase();
    return (
      response.includes('permanent_bounce') ||
      response.includes('bounce') ||
      response.includes('complaint') ||
      response.includes('complained')
    );
  });
}

export async function classifyD1LifecycleRecipient(
  database: IAccountDatabase,
  userId: string,
  campaign: ICampaignSignal,
  scheduledFor: Date,
  now: Date
): Promise<IRecipientValueClassification> {
  const signals = await readLifecycleRecipientSignals(database, userId, now);
  const customer = signals?.customer;
  const suppressedReason =
    customer && campaign.preference_key && customer[campaign.preference_key] === 0
      ? 'suppressed_preference'
      : hasDeliverabilityFailure(signals?.failures ?? [])
        ? 'suppressed_email_status'
        : null;
  return classifyRecipient({
    emailType: campaign.email_type,
    campaignKey: campaign.key,
    campaignPriority: ensurePriority(campaign.priority),
    campaignSortPriority: campaign.sort_priority,
    priorPackPurchase: customer?.prior_pack_purchase === 1,
    priorSubscriptionTransaction: customer?.prior_subscription_transaction === 1,
    subscriptionStatus: customer?.subscription_status,
    recentIntents: signals?.intents.map(intent => ({
      audienceKey: intent.audience_key,
      status: intent.status,
      lastSeenAt: intent.last_seen_at,
    })),
    creditsConsumed: customer?.credits_consumed,
    emailEngagedWithin90Days: customer?.email_engaged === 1,
    country: customer?.signup_country,
    createdAt: now,
    scheduledFor,
    suppressedReason,
    now,
  });
}
